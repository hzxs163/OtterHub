var assert = require("assert");
const fs = require("fs");
const path = require("path");
const FormData = require("form-data");

const API_URL = "http://localhost:8788";
const PASSWORD = "123456";
const API_TOKEN = "123456";
const trashPrefix = "trash:";

describe("API Endpoints", function () {
  // Shared state across tests
  let uploadedFileKey;
  let authCookie;

  // 登录
  describe("POST /auth/login", function () {
    it("should login successfully and get auth cookie", async function () {
      const response = await fetch(`${API_URL}/auth/login`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ password: PASSWORD }),
      });

      assert.equal(response.status, 200);

      const result = await response.json();
      assert.ok(result.success);

      // Extract the auth cookie from the Set-Cookie header
      const setCookieHeader = response.headers.get("Set-Cookie");
      assert.ok(setCookieHeader, "No Set-Cookie header in response");

      // Parse the auth cookie value
      const authMatch = setCookieHeader.match(/auth=([^;]+)/);
      assert.ok(authMatch, "No auth cookie found");
      authCookie = `auth=${authMatch[1]}`;
    });
  });

  // API Token 鉴权测试
  describe("API Token Authentication", function () {
    it("should access protected route with valid API Token", async function () {
      const response = await fetch(`${API_URL}/file/list`, {
        headers: {
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });

      assert.equal(response.status, 200);
      const result = await response.json();
      assert.ok(result.success);
    });

    it("should fail with invalid API Token", async function () {
      const response = await fetch(`${API_URL}/file/list`, {
        headers: {
          Authorization: "Bearer invalid_token",
        },
      });

      assert.equal(response.status, 401);
    });

    it("should work for file upload using API Token", async function () {
      const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
      const fileBuffer = fs.readFileSync(filePath);

      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: "token-test.svg",
        contentType: "image/svg+xml",
      });

      const response = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: form.getBuffer(),
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });

      assert.equal(response.status, 200);
      const result = await response.json();
      assert.ok(result.success);

      // 清理测试上传的文件
      const fileKey = result.data;
      await fetch(`${API_URL}/file/${fileKey}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });
    });
  });

  // 上传
  describe("POST /upload", function () {
    it("should upload the file successfully", async function () {
      const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
      const fileBuffer = fs.readFileSync(filePath);

      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: "otterhub-icon.svg",
        contentType: "image/svg+xml",
      });

      // Get headers from form-data and add auth cookie
      const formHeaders = form.getHeaders();
      const headers = {
        ...formHeaders,
        Cookie: authCookie,
      };

      const response = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: form.getBuffer(),
        headers,
      });

      assert.equal(response.status, 200);

      const result = await response.json();
      assert.ok(result.success);
      assert.ok(result.data);

      // Store the uploaded file key for the next test
      uploadedFileKey = result.data;
    });
  });

  // 获取
  describe("GET /file/:key", function () {
    it("should return the uploaded file without error", async function () {
      // Skip if the upload test didn't store a URL
      if (!uploadedFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/file/${uploadedFileKey}`, {
        headers: {
          Cookie: authCookie,
        },
      });
      assert.equal(response.status, 200);

      // Check that the response is the SVG we uploaded
      const responseText = await response.text();
      assert.ok(
        responseText.includes("otterhub-icon.svg") ||
          responseText.includes("svg")
      );
    });
  });

  // 回收站测试
  describe("Trash API Endpoints", function () {
    it("should move the file to trash successfully", async function () {
      if (!uploadedFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/trash/${uploadedFileKey}/move`, {
        method: "POST",
        headers: {
          Cookie: authCookie,
        },
      });
      assert.equal(response.status, 200);

      const result = await response.json();
      assert.ok(result.success);
    });

    it("should fetch the file from trash", async function () {
      if (!uploadedFileKey) {
        this.skip();
      }

      // 移入回收站后，原始路径应该返回 404 (或失败)
      const originalResponse = await fetch(
        `${API_URL}/file/${uploadedFileKey}`,
        {
          headers: {
            Cookie: authCookie,
          },
        }
      );
      assert.notEqual(originalResponse.status, 200);

      // 从回收站路径应该可以访问到文件内容
      const trashResponse = await fetch(
        `${API_URL}/trash/${trashPrefix}${uploadedFileKey}`,
        {
          headers: {
            Cookie: authCookie,
          },
        }
      );
      assert.equal(trashResponse.status, 200);
      const text = await trashResponse.text();
      assert.ok(text.includes("svg"));
    });

    it("should restore the file from trash successfully", async function () {
      if (!uploadedFileKey) {
        this.skip();
      }

      const trashKey = `${trashPrefix}${uploadedFileKey}`;
      const response = await fetch(`${API_URL}/trash/${trashKey}/restore`, {
        method: "POST",
        headers: {
          Cookie: authCookie,
        },
      });
      assert.equal(response.status, 200);

      const result = await response.json();
      assert.ok(result.success);

      // 还原后，原始路径应该恢复访问
      const restoredResponse = await fetch(
        `${API_URL}/file/${uploadedFileKey}`,
        {
          headers: {
            Cookie: authCookie,
          },
        }
      );
      assert.equal(restoredResponse.status, 200);
    });
  });

  // 删除
  describe("DELETE /file/:key", function () {
    it("should delete the uploaded file successfully", async function () {
      // Skip if the upload test didn't store a URL
      if (!uploadedFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/file/${uploadedFileKey}`, {
        method: "DELETE",
        headers: {
          Cookie: authCookie,
        },
      });
      assert.equal(response.status, 200);

      const result = await response.json();
      assert.ok(result.success);
    });
  });

  // WebDAV 只读接口
  describe("WebDAV (read-only)", function () {
    const BASIC_AUTH = `Basic ${Buffer.from(`webdav:${API_TOKEN}`).toString(
      "base64"
    )}`;
    let webdavFileKey;

    it("OPTIONS should reject without auth", async function () {
      const response = await fetch(`${API_URL}/webdav/`, {
        method: "OPTIONS",
      });
      assert.equal(response.status, 401);
    });

    it("OPTIONS should return DAV headers", async function () {
      const response = await fetch(`${API_URL}/webdav/`, {
        method: "OPTIONS",
        headers: { Authorization: BASIC_AUTH },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("DAV"), "1");
    });

    it("PROPFIND root should return 207 multistatus", async function () {
      const response = await fetch(`${API_URL}/webdav/`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "1" },
      });
      assert.equal(response.status, 207);
      const text = await response.text();
      assert.ok(text.includes("<D:multistatus"));
    });

    it("should upload a file for WebDAV tests", async function () {
      const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
      const fileBuffer = fs.readFileSync(filePath);

      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: "otterhub-icon.svg",
        contentType: "image/svg+xml",
      });

      const response = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: form.getBuffer(),
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });
      assert.equal(response.status, 200);

      const result = await response.json();
      assert.ok(result.success);
      webdavFileKey = result.data;
    });

    it("PROPFIND /img should list the uploaded file", async function () {
      if (!webdavFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/webdav/img/`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "1" },
      });
      assert.equal(response.status, 207);
      const text = await response.text();
      assert.ok(text.includes("otterhub-icon.svg"));
      assert.ok(text.includes("<D:getcontentlength>"));
    });

    it("GET should return the file content", async function () {
      if (!webdavFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/webdav/img/otterhub-icon.svg`, {
        headers: { Authorization: BASIC_AUTH },
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.ok(text.includes("svg"));
    });

    it("HEAD should return headers without body", async function () {
      if (!webdavFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/webdav/img/otterhub-icon.svg`, {
        method: "HEAD",
        headers: { Authorization: BASIC_AUTH },
      });
      assert.equal(response.status, 200);
      const text = await response.text();
      assert.equal(text.length, 0);
    });

    it("PROPFIND file Depth 0 should return the file props", async function () {
      if (!webdavFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/webdav/img/otterhub-icon.svg`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "0" },
      });
      assert.equal(response.status, 207);
      const text = await response.text();
      assert.ok(text.includes("otterhub-icon.svg"));
      assert.ok(text.includes("<D:getcontentlength>"));
    });

    it("PROPFIND unknown path should return 404", async function () {
      const response = await fetch(`${API_URL}/webdav/unknown/`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "1" },
      });
      assert.equal(response.status, 404);
    });

    it("PUT should be rejected (read-only)", async function () {
      if (!webdavFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/webdav/img/otterhub-icon.svg`, {
        method: "PUT",
        headers: { Authorization: BASIC_AUTH },
        body: "x",
      });
      assert.equal(response.status, 405);
    });

    it("should clean up the uploaded file", async function () {
      if (!webdavFileKey) {
        this.skip();
      }

      const response = await fetch(`${API_URL}/file/${webdavFileKey}`, {
        method: "DELETE",
        headers: {
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });
      assert.equal(response.status, 200);
    });

    it("DELETE should remove the file from the WebDAV index", async function () {
      const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
      const fileBuffer = fs.readFileSync(filePath);
      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: "webdav-index-test.svg",
        contentType: "image/svg+xml",
      });
      const up = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: form.getBuffer(),
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });
      assert.equal(up.status, 200);
      const key = (await up.json()).data;

      const before = await fetch(`${API_URL}/webdav/img/`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "1" },
      });
      assert.ok((await before.text()).includes("webdav-index-test.svg"));

      const del = await fetch(`${API_URL}/file/${key}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${API_TOKEN}` },
      });
      assert.equal(del.status, 200);

      const after = await fetch(`${API_URL}/webdav/img/`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "1" },
      });
      assert.ok(!(await after.text()).includes("webdav-index-test.svg"));
    });

    it("trash move/restore should update the WebDAV index", async function () {
      const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
      const fileBuffer = fs.readFileSync(filePath);
      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: "webdav-trash-test.svg",
        contentType: "image/svg+xml",
      });
      const up = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: form.getBuffer(),
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });
      assert.equal(up.status, 200);
      const key = (await up.json()).data;

      const propfind = async () =>
        (
          await fetch(`${API_URL}/webdav/img/`, {
            method: "PROPFIND",
            headers: { Authorization: BASIC_AUTH, Depth: "1" },
          })
        ).text();

      const move = await fetch(`${API_URL}/trash/${key}/move`, {
        method: "POST",
        headers: { Authorization: `Bearer ${API_TOKEN}` },
      });
      assert.equal(move.status, 200);
      assert.ok(!(await propfind()).includes("webdav-trash-test.svg"));

      const restore = await fetch(
        `${API_URL}/trash/${trashPrefix}${key}/restore`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${API_TOKEN}` },
        }
      );
      assert.equal(restore.status, 200);
      assert.ok((await propfind()).includes("webdav-trash-test.svg"));

      await fetch(`${API_URL}/file/${key}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${API_TOKEN}` },
      });
    });

    it("POST /webdav/rebuild should rebuild the index", async function () {
      const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
      const fileBuffer = fs.readFileSync(filePath);
      const form = new FormData();
      form.append("file", fileBuffer, {
        filename: "webdav-rebuild-test.svg",
        contentType: "image/svg+xml",
      });
      const up = await fetch(`${API_URL}/upload`, {
        method: "POST",
        body: form.getBuffer(),
        headers: {
          ...form.getHeaders(),
          Authorization: `Bearer ${API_TOKEN}`,
        },
      });
      assert.equal(up.status, 200);
      const key = (await up.json()).data;

      const rebuild = await fetch(`${API_URL}/webdav/rebuild`, {
        method: "POST",
        headers: {
          Authorization: BASIC_AUTH,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ type: "img" }),
      });
      assert.equal(rebuild.status, 200);
      const rebuildResult = await rebuild.json();
      assert.ok(rebuildResult.success);

      const propfind = await fetch(`${API_URL}/webdav/img/`, {
        method: "PROPFIND",
        headers: { Authorization: BASIC_AUTH, Depth: "1" },
      });
      assert.ok((await propfind.text()).includes("webdav-rebuild-test.svg"));

      await fetch(`${API_URL}/file/${key}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${API_TOKEN}` },
      });
    });
  });

  describe("POST /trash/empty", function () {
    it("should delete all trashed files and finish with nextCursor null", async function () {
      const uploadAndTrash = async (name) => {
        const filePath = path.join(__dirname, "../public/otterhub-icon.svg");
        const form = new FormData();
        form.append("file", fs.readFileSync(filePath), {
          filename: name,
          contentType: "image/svg+xml",
        });
        const up = await fetch(`${API_URL}/upload`, {
          method: "POST",
          body: form.getBuffer(),
          headers: {
            ...form.getHeaders(),
            Authorization: `Bearer ${API_TOKEN}`,
          },
        });
        assert.equal(up.status, 200);
        const key = (await up.json()).data;
        const move = await fetch(`${API_URL}/trash/${key}/move`, {
          method: "POST",
          headers: { Authorization: `Bearer ${API_TOKEN}` },
        });
        assert.equal(move.status, 200);
        return key;
      };

      const keys = await Promise.all(
        ["empty-1.svg", "empty-2.svg", "empty-3.svg"].map(uploadAndTrash)
      );

      let cursor;
      let totalDeleted = 0;
      let nextCursor = "initial";
      let rounds = 0;
      while (nextCursor && rounds < 10) {
        const url = cursor
          ? `${API_URL}/trash/empty?cursor=${encodeURIComponent(cursor)}`
          : `${API_URL}/trash/empty`;
        const res = await fetch(url, {
          method: "POST",
          headers: { Authorization: `Bearer ${API_TOKEN}` },
        });
        assert.equal(res.status, 200);
        const body = await res.json();
        assert.ok(body.success);
        totalDeleted += body.data.deleted;
        nextCursor = body.data.nextCursor;
        cursor = nextCursor;
        rounds++;
      }

      assert.equal(nextCursor, null);
      assert.ok(totalDeleted >= 3, `deleted ${totalDeleted}`);

      // 所有条目都应已删除，且回收站索引清空
      for (const key of keys) {
        const res = await fetch(`${API_URL}/trash/${trashPrefix}${key}`, {
          headers: { Authorization: `Bearer ${API_TOKEN}` },
        });
        assert.notEqual(res.status, 200);
      }
      const list = await fetch(
        `${API_URL}/file/list?fileType=trash&index=1&limit=100`,
        { headers: { Authorization: `Bearer ${API_TOKEN}` } }
      );
      const body = await list.json();
      assert.equal(body.data.total, 0);
    });
  });
});
