import { Hono } from 'hono';
import { FileMetadata, FileTag } from '@shared/types';
import { getUniqueFileId, buildKeyId, getFileExt } from '@utils/file';
import { getFileTypeByMimeOrName } from '@shared/utils/file';
import { DBAdapterFactory } from '@utils/db-adapter';
import { authMiddleware } from '../middleware/auth';
import { fail, ok } from '@utils/response';
import type { Env, KVNamespace } from '../types/hono';

export const davRoutes = new Hono<{ Bindings: Env }>();

// Apply auth to all DAV routes
davRoutes.use('*', authMiddleware);

// Helper: get file key from path
function getKeyFromPath(path: string): string {
  // path is like "/dav/some-key" or "/dav/"
  const decoded = decodeURIComponent(path.replace(/^\/dav\//, ''));
  return decoded;
}

// Helper: list all files from KV
async function listAllFiles(kv: KVNamespace): Promise<Array<{ key: string; metadata: FileMetadata }>> {
  const items: Array<{ key: string; metadata: FileMetadata }> = [];
  let cursor: string | undefined;
  do {
    const result = await kv.list({ limit: 100, cursor });
    for (const item of result.keys) {
      if (item.metadata) {
        items.push({ key: item.name, metadata: item.metadata });
      }
    }
    cursor = result.cursor;
  } while (cursor);
  return items;
}

// Helper: format date for WebDAV
function formatWebDAVDate(timestamp: number): string {
  return new Date(timestamp).toUTCString();
}

// Helper: generate ETag
function generateETag(key: string, uploadedAt: number): string {
  return `"${Buffer.from(key + uploadedAt).toString('base64').slice(0, 16)}"`;
}

// Helper: escape XML
function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

// Helper: build PROPFIND XML response
function buildPropFindXml(
  items: Array<{ key: string; metadata: FileMetadata }>,
  hrefPrefix: string
): string {
  let xml = '<?xml version="1.0" encoding="utf-8"?>\n';
  xml += '<d:multistatus xmlns:d="DAV:">\n';

  for (const { key, metadata } of items) {
    const href = `${hrefPrefix}/${encodeURIComponent(key)}`;
    const displayName = escapeXml(metadata.fileName || key);
    const contentLength = metadata.fileSize || 0;
    const lastMod = formatWebDAVDate(metadata.uploadedAt);
    const etag = generateETag(key, metadata.uploadedAt);
    const isPrivate = metadata.tags?.includes(FileTag.Private) || false;

    xml += '  <d:response>\n';
    xml += `    <d:href>${href}</d:href>\n`;
    xml += '    <d:propstat>\n';
    xml += '      <d:prop>\n';
    xml += `        <d:displayname>${displayName}</d:displayname>\n`;
    xml += `        <d:getcontentlength>${contentLength}</d:getcontentlength>\n`;
    xml += `        <d:getlastmodification>${lastMod}</d:getlastmodification>\n`;
    xml += `        <d:getetag>${etag}</d:getetag>\n`;
    if (isPrivate) {
      xml += '      <d:private />\n';
    }
    xml += '      </d:prop>\n';
    xml += '      <d:status>HTTP/1.1 200 OK</d:status>\n';
    xml += '    </d:propstat>\n';
    xml += '  </d:response>\n';
  }

  xml += '</d:multistatus>\n';
  return xml;
}

// OPTIONS - capabilities
davRoutes.options('/{*path}', (c) => {
  return new Response(null, {
    status: 204,
    headers: {
      'DAV': '1, 2',
      'Allow': 'OPTIONS, PROPFIND, GET, PUT, DELETE',
      'MS-Author-Via': 'DAV',
    },
  });
});

// GET / PROPFIND - serve file or list files
davRoutes.all('/{*path}', async (c) => {
  const method = c.req.method;
  const path = c.req.param('path') || '';
  const key = getKeyFromPath('/' + path);

  // PROPFIND - list files with properties
  if (method === 'PROPFIND') {
    const kv = c.env.oh_file_url;
    const hrefPrefix = new URL(c.req.url).origin + '/dav';

    try {
      if (!key) {
        const kvItems = await listAllFiles(kv);
        const xml = buildPropFindXml(kvItems, hrefPrefix);
        return new Response(xml, {
          status: 207,
          headers: {
            'Content-Type': 'application/xml; charset=utf-8',
            'DAV': '1, 2',
          },
        });
      }

      const item = await kv.getWithMetadata(key);
      if (!item || !item.metadata) {
        return fail(c, 'File not found', 404);
      }

      const kvItem = { key, metadata: item.metadata as FileMetadata };
      const xml = buildPropFindXml([kvItem], hrefPrefix);
      return new Response(xml, {
        status: 207,
        headers: {
          'Content-Type': 'application/xml; charset=utf-8',
          'DAV': '1, 2',
        },
      });
    } catch (error: any) {
      console.error('PROPFIND error:', error);
      return fail(c, error.message, 500);
    }
  }

  // GET - serve file
  if (method === 'GET') {
    if (!key) {
      return new Response('Use PROPFIND to list files', { status: 405 });
    }

    const { getAuthorizedFileAccess } = await import('./file/access');
    const access = await getAuthorizedFileAccess(c.env, c.req.raw, key);

    if (access instanceof Response) {
      return access;
    }

    const { db, isPrivate } = access;

    try {
      if (c.req.header('Range')) {
        return await db.get(key, c.req.raw);
      }

      const resp = await db.get(key, c.req.raw);

      if (isPrivate) {
        resp.headers.set('Cache-Control', 'private, no-store, max-age=0');
      }

      return resp;
    } catch (error: any) {
      console.error('DAV GET error:', error);
      return fail(c, error.message, 500);
    }
  }

  return new Response('Method Not Allowed', { status: 405 });
});

// PUT - upload file
davRoutes.put('/{*path}', async (c) => {
  const path = c.req.param('path') || '';
  const key = getKeyFromPath('/' + path);

  if (!key) {
    return fail(c, 'Invalid file path', 400);
  }

  // Extract filename from key (the key IS the filename in WebDAV)
  const fileName = key;

  // Determine file type
  const mimeType = c.req.header('Content-Type') || '';
  const fileType = getFileTypeByMimeOrName(mimeType, fileName);

  // Generate internal key
  const ext = getFileExt(fileName) || '';
  const fileId = getUniqueFileId();
  const internalKey = buildKeyId(fileType, fileId, ext);

  try {
    const body = await c.req.raw.arrayBuffer();
    const file = new File([body], fileName, { type: mimeType });

    const db = DBAdapterFactory.getAdapter(c.env);
    const metadata: FileMetadata = {
      fileName,
      fileSize: file.size,
      uploadedAt: Date.now(),
      liked: false,
    };

    await db.uploadFile(file, metadata);

    // Also store metadata in KV for listing
    const kv = c.env.oh_file_url;
    await kv.put(internalKey, '', { metadata });

    return ok(c, { key: internalKey, fileName }, 'File uploaded');
  } catch (error: any) {
    console.error('DAV PUT error:', error);
    return fail(c, error.message, 500);
  }
});

// DELETE - delete file
davRoutes.delete('/{*path}', async (c) => {
  const path = c.req.param('path') || '';
  const key = getKeyFromPath('/' + path);

  if (!key) {
    return fail(c, 'Invalid file path', 400);
  }

  try {
    const db = DBAdapterFactory.getAdapter(c.env);
    const { isDeleted } = await db.delete(key);

    if (!isDeleted) {
      return fail(c, 'File not found', 404);
    }

    // Clean up cache
    const { deleteFileCache } = await import('@utils/cache');
    const url = new URL(c.req.url);
    await deleteFileCache(url.origin, key);

    return ok(c, { key }, 'File deleted');
  } catch (error: any) {
    console.error('DAV DELETE error:', error);
    return fail(c, error.message, 500);
  }
});