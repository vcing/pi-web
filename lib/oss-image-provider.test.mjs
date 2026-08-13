import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./oss-image-provider.ts");
}

test("read tool image results are uploaded and replaced with compact OSS markers", async () => {
  const { persistReadToolResultImages } = await loadSubject();
  const { parseOssImageMarker } = await import("./oss-image-ref.ts");
  const bytes = Buffer.from("processed image bytes");
  let uploads = 0;

  const result = await persistReadToolResultImages({
    toolName: "read",
    input: { path: "/tmp/screenshots/example.png" },
    content: [
      { type: "text", text: "Read image file [image/png]" },
      { type: "image", data: bytes.toString("base64"), mimeType: "image/png" },
    ],
  }, async (data, mimeType, name) => {
    uploads += 1;
    assert.deepEqual(data, bytes);
    assert.equal(mimeType, "image/png");
    assert.equal(name, "example.png");
    return {
      key: "pi-web/attachments/2026/08/11/tool-result.png",
      mimeType,
      size: data.length,
      name,
    };
  });

  assert.equal(uploads, 1);
  assert.equal(result?.isError, undefined);
  assert.equal(result?.content?.[0].type, "text");
  assert.equal(result?.content?.[1].type, "image");
  assert.deepEqual(parseOssImageMarker(result?.content?.[1].data), {
    key: "pi-web/attachments/2026/08/11/tool-result.png",
    mimeType: "image/png",
    size: bytes.length,
    name: "example.png",
  });
  assert.notEqual(result?.content?.[1].data, bytes.toString("base64"));
});

test("already persisted and non-read images are left untouched", async () => {
  const { persistReadToolResultImages } = await loadSubject();
  const { createOssImageMarker } = await import("./oss-image-ref.ts");
  const marker = createOssImageMarker({
    key: "pi-web/attachments/2026/08/11/existing.png",
    mimeType: "image/png",
    size: 12,
  });
  let uploads = 0;
  const upload = async () => {
    uploads += 1;
    throw new Error("must not upload");
  };

  assert.equal(await persistReadToolResultImages({
    toolName: "read",
    input: { path: "existing.png" },
    content: [{ type: "image", data: marker, mimeType: "image/png" }],
  }, upload), undefined);
  assert.equal(await persistReadToolResultImages({
    toolName: "other-tool",
    input: {},
    content: [{ type: "image", data: Buffer.from("x").toString("base64"), mimeType: "image/png" }],
  }, upload), undefined);
  assert.equal(uploads, 0);
});

test("OSS upload failures remove base64 instead of persisting it", async () => {
  const { persistReadToolResultImages } = await loadSubject();
  const base64 = Buffer.from("sensitive image bytes").toString("base64");

  const result = await persistReadToolResultImages({
    toolName: "read",
    input: { path: "broken.png" },
    content: [{ type: "image", data: base64, mimeType: "image/png" }],
  }, async () => {
    throw new Error("temporary OSS failure");
  });

  assert.equal(result?.isError, true);
  assert.equal(result?.content?.length, 1);
  assert.equal(result?.content?.[0].type, "text");
  assert.match(result?.content?.[0].text ?? "", /failed to persist read result to OSS/);
  assert.doesNotMatch(JSON.stringify(result), new RegExp(base64));
});

test("the hidden extension guards finalized message persistence as well as tool results", async () => {
  const { registerOssReadToolImagePersistence } = await loadSubject();
  const { parseOssImageMarker } = await import("./oss-image-ref.ts");
  const handlers = new Map();
  const pi = {
    on(event, handler) {
      handlers.set(event, handler);
    },
  };
  const bytes = Buffer.from("late image bytes");

  registerOssReadToolImagePersistence(pi, async (data, mimeType) => ({
    key: "pi-web/attachments/2026/08/11/finalized.png",
    mimeType,
    size: data.length,
  }));

  assert.deepEqual([...handlers.keys()], ["tool_result", "message_end"]);
  const result = await handlers.get("message_end")({
    type: "message_end",
    message: {
      role: "toolResult",
      toolCallId: "call-1",
      toolName: "read",
      content: [{ type: "image", data: bytes.toString("base64"), mimeType: "image/png" }],
      isError: false,
      timestamp: Date.now(),
    },
  });

  assert.equal(result?.message?.role, "toolResult");
  assert.deepEqual(parseOssImageMarker(result?.message?.content?.[0].data), {
    key: "pi-web/attachments/2026/08/11/finalized.png",
    mimeType: "image/png",
    size: bytes.length,
  });
});
