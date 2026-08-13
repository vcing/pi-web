import assert from "node:assert/strict";
import test from "node:test";

async function loadSubject() {
  return import("./oss-image-ref.ts");
}

const reference = {
  key: "pi-web/attachments/2026/08/07/example.png",
  mimeType: "image/png",
  size: 1234,
  name: "example.png",
};

test("round-trips compact OSS image markers", async () => {
  const { createOssImageMarker, parseOssImageMarker } = await loadSubject();
  const marker = createOssImageMarker(reference);

  assert.deepEqual(parseOssImageMarker(marker), reference);
  assert.equal(parseOssImageMarker("not-an-attachment"), null);
  assert.equal(parseOssImageMarker(createOssImageMarker({ ...reference, key: "../secret" })), null);
});

test("replaces Pi-generated image data URLs with one fresh signed URL per object", async () => {
  const { createOssImageMarker, replaceOssImageMarkersInPayload } = await loadSubject();
  const marker = createOssImageMarker(reference);
  const input = {
    input: [{
      role: "user",
      content: [
        { type: "input_image", image_url: `data:image/png;base64,${marker}` },
        { type: "input_image", image_url: `data:image/png;base64,${marker}` },
      ],
    }],
  };
  let calls = 0;

  const output = await replaceOssImageMarkersInPayload(input, async (value) => {
    calls += 1;
    assert.deepEqual(value, reference);
    return "https://example.oss/image?signature=fresh";
  });

  assert.equal(calls, 1);
  assert.deepEqual(output, {
    input: [{
      role: "user",
      content: [
        { type: "input_image", image_url: "https://example.oss/image?signature=fresh" },
        { type: "input_image", image_url: "https://example.oss/image?signature=fresh" },
      ],
    }],
  });
});
