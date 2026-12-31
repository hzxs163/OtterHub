/**
 * 从音频文件中提取内嵌封面（ID3v2 APIC / FLAC PICTURE）。
 *
 * Telegram 的 sendAudio 不会为 bot 上传的音频返回缩略图，
 * 因此音频封面需要前端在上传前自行提取，作为图片一并上传。
 */

const readBytes = async (
  file: Blob,
  start: number,
  length: number
): Promise<Uint8Array> => {
  const buf = await file.slice(start, start + length).arrayBuffer();
  return new Uint8Array(buf);
};

/** 读取 ID3v2 同步安全整数（4 字节） */
const synchsafe = (b: Uint8Array, off: number): number =>
  ((b[off] & 0x7f) << 21) |
  ((b[off + 1] & 0x7f) << 14) |
  ((b[off + 2] & 0x7f) << 7) |
  (b[off + 3] & 0x7f);

const bytesToStr = (b: Uint8Array, off: number, len: number) =>
  String.fromCharCode(...b.slice(off, off + len));

/** 从 MP3/M4A? 的 ID3v2 标签提取 APIC 封面 */
async function extractId3Cover(file: Blob): Promise<Blob | null> {
  const header = await readBytes(file, 0, 10);
  if (header[0] !== 0x49 || header[1] !== 0x44 || header[2] !== 0x33) {
    return null; // 非 ID3
  }

  const major = header[3];
  const tagSize = synchsafe(header, 6);
  let offset = 10;

  // 跳过扩展头（v2.3/v2.4）
  const flags = header[5];
  if (major === 3 && flags & 0x40) {
    const ext = await readBytes(file, offset, 4);
    const extSize = (ext[0] << 24) | (ext[1] << 16) | (ext[2] << 8) | ext[3];
    offset += 4 + extSize;
  } else if (major === 4 && flags & 0x40) {
    const ext = await readBytes(file, offset, 4);
    const extSize = synchsafe(ext, 0);
    offset += 4 + extSize;
  }

  const end = 10 + tagSize;

  while (offset + 10 <= end) {
    const frameHeader = await readBytes(file, offset, 10);
    const frameId = bytesToStr(frameHeader, 0, 4);
    if (!frameId.trim()) break;

    let frameSize: number;
    if (major === 4) {
      frameSize = synchsafe(frameHeader, 4);
    } else {
      frameSize =
        (frameHeader[4] << 24) |
        (frameHeader[5] << 16) |
        (frameHeader[6] << 8) |
        frameHeader[7];
    }

    if (frameSize <= 0 || offset + 10 + frameSize > end) {
      break;
    }

    if (frameId === "APIC" || frameId === "PIC") {
      const body = await readBytes(file, offset + 10, frameSize);
      // APIC(v2.3/4): text编码(1) + MIME(以0结尾) + 图片类型(1) + 描述(按编码结尾) + 图片数据
      // PIC(v2.2):    text编码(1) + 图片格式(3字符) + 图片类型(1) + 描述(按编码结尾) + 图片数据
      let pos = 1;
      const encoding = body[0];

      let mime = "";
      if (frameId === "APIC") {
        while (pos < body.length && body[pos] !== 0) {
          mime += String.fromCharCode(body[pos]);
          pos++;
        }
        pos++; // 跳过 MIME 的 0
      } else {
        // PIC: 3 字节图片格式（如 JPG/PNG）
        mime =
          "image/" +
          bytesToStr(body, pos, 3).toLowerCase().replace("jpg", "jpeg");
        pos += 3;
      }
      pos++; // 跳过图片类型

      // 描述：ISO-8859-1/UTF-8 以单个 0 结尾；UTF-16 以双 0 结尾
      if (encoding === 1 || encoding === 2) {
        while (
          pos < body.length &&
          !(body[pos] === 0 && pos + 1 < body.length && body[pos + 1] === 0)
        ) {
          pos++;
        }
        pos += 2;
      } else {
        while (pos < body.length && body[pos] !== 0) {
          pos++;
        }
        pos += 1;
      }

      if (pos >= body.length) return null;
      const img = body.slice(pos);
      const type = mime || "image/jpeg";
      return new Blob(
        [
          img.buffer.slice(
            img.byteOffset,
            img.byteOffset + img.byteLength
          ) as ArrayBuffer,
        ],
        { type }
      );
    }

    offset += 10 + frameSize;
  }

  return null;
}

/** 从 FLAC 的 PICTURE metadata block 提取封面 */
async function extractFlacCover(file: Blob): Promise<Blob | null> {
  const header = await readBytes(file, 0, 4);
  if (
    header[0] !== 0x66 ||
    header[1] !== 0x4c ||
    header[2] !== 0x61 ||
    header[3] !== 0x43
  ) {
    return null; // 非 fLaC
  }

  let offset = 4;
  while (true) {
    const blockHeader = await readBytes(file, offset, 4);
    const isLast = blockHeader[0] & 0x80;
    const blockType = blockHeader[0] & 0x7f;
    const blockSize =
      (blockHeader[1] << 16) | (blockHeader[2] << 8) | blockHeader[3];

    if (blockType === 6) {
      // PICTURE: type(4) mimeLen(4) mime descLen(4) desc
      //         width(4) height(4) depth(4) colors(4) dataLen(4) data
      const body = await readBytes(file, offset + 4, blockSize);
      let pos = 0;
      const read32 = () => {
        const v =
          (body[pos] << 24) |
          (body[pos + 1] << 16) |
          (body[pos + 2] << 8) |
          body[pos + 3];
        pos += 4;
        return v;
      };

      read32(); // picture type
      const mimeLen = read32();
      const mime = bytesToStr(body, pos, mimeLen);
      pos += mimeLen;
      const descLen = read32();
      pos += descLen;
      pos += 16; // width/height/depth/colors
      const dataLen = read32();

      const img = body.slice(pos, pos + dataLen);
      return new Blob(
        [
          img.buffer.slice(
            img.byteOffset,
            img.byteOffset + img.byteLength
          ) as ArrayBuffer,
        ],
        { type: mime || "image/jpeg" }
      );
    }

    offset += 4 + blockSize;
    if (isLast) break;
  }

  return null;
}

/**
 * 尝试提取音频内嵌封面。返回封面 Blob 或 null。
 */
export async function extractAudioCover(file: Blob): Promise<Blob | null> {
  try {
    return (
      (await extractId3Cover(file)) || (await extractFlacCover(file)) || null
    );
  } catch {
    return null;
  }
}
