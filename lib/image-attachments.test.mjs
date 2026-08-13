import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

async function loadSubject() {
  return import("./image-attachments.ts");
}

const image = { type: "image", mimeType: "image/png", data: "YWJj" };

test("calculates padded base64 byte lengths and rejects invalid data", async () => {
  const { getBase64DecodedByteLength } = await loadSubject();

  assert.equal(getBase64DecodedByteLength("YQ=="), 1);
  assert.equal(getBase64DecodedByteLength("YWI="), 2);
  assert.equal(getBase64DecodedByteLength("YWJj"), 3);
  assert.equal(getBase64DecodedByteLength("not base64!"), null);
});

test("configures Next proxy capacity above the encoded attachment budget", async () => {
  const configSource = await readFile(new URL("../next.config.ts", import.meta.url), "utf8");
  assert.match(configSource, /proxyClientMaxBodySize:\s*"64mb"/);
});

test("rejects invalid, oversized, excessive-total, and too many image attachments", async () => {
  const {
    MAX_ATTACHED_IMAGE_BYTES,
    MAX_ATTACHED_IMAGES,
    MAX_TOTAL_ATTACHED_IMAGE_BYTES,
    validateAgentImages,
  } = await loadSubject();
  const oversizedData = "AAAA".repeat(Math.ceil((MAX_ATTACHED_IMAGE_BYTES + 1) / 3));
  const maxSizedData = Buffer.alloc(MAX_ATTACHED_IMAGE_BYTES).toString("base64");

  assert.equal(validateAgentImages([image]), null);
  assert.match(validateAgentImages([{ ...image, mimeType: "text/plain" }]), /valid image attachment/);
  assert.match(
    validateAgentImages([{ ...image, data: oversizedData }]),
    new RegExp(`${MAX_ATTACHED_IMAGE_BYTES / (1024 * 1024)}MB`),
  );
  assert.match(validateAgentImages([
    { ...image, data: maxSizedData },
    { ...image, data: maxSizedData },
    image,
  ]), new RegExp(`${MAX_TOTAL_ATTACHED_IMAGE_BYTES / (1024 * 1024)}MB`));
  assert.match(validateAgentImages(Array.from({ length: MAX_ATTACHED_IMAGES + 1 }, () => image)), /at most/);
});

test("accepts compact OSS image references without counting marker text as image bytes", async () => {
  const { createOssImageMarker } = await import("./oss-image-ref.ts");
  const { getImageAttachmentByteLength, validateAgentImages } = await loadSubject();
  const marker = createOssImageMarker({
    key: "pi-web/attachments/2026/08/07/example.png",
    mimeType: "image/png",
    size: 5 * 1024 * 1024,
  });
  const attachment = { type: "image", mimeType: "image/png", data: marker };

  assert.equal(getImageAttachmentByteLength(attachment), 5 * 1024 * 1024);
  assert.equal(validateAgentImages([attachment]), null);
  assert.match(validateAgentImages([{ ...attachment, mimeType: "image/jpeg" }]), /valid image attachment/);
});
