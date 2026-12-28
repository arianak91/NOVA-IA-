import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import test from "node:test";
import { onRequestPost } from "../functions/api/generate-image.js";

const PNG_SIGNATURE = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) {
      crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const typeBytes = new TextEncoder().encode(type);
  const chunk = new Uint8Array(12 + data.length);
  new DataView(chunk.buffer).setUint32(0, data.length);
  chunk.set(typeBytes, 4);
  chunk.set(data, 8);
  new DataView(chunk.buffer).setUint32(8 + data.length, crc32(chunk.subarray(4, 8 + data.length)));
  return chunk;
}

function createPng(width, height) {
  const header = new Uint8Array(13);
  const headerView = new DataView(header.buffer);
  headerView.setUint32(0, width);
  headerView.setUint32(4, height);
  header.set([8, 6, 0, 0, 0], 8);

  const pixels = new Uint8Array(height * (width * 4 + 1));
  return concatenate(
    PNG_SIGNATURE,
    pngChunk("IHDR", header),
    pngChunk("IDAT", deflateSync(pixels)),
    pngChunk("IEND", new Uint8Array())
  );
}

function createJpeg(width, height) {
  return Uint8Array.from([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08,
    height >> 8, height & 0xff,
    width >> 8, width & 0xff,
    1, 1, 0x11, 0,
    0xff, 0xda, 0x00, 0x08, 1, 1, 0, 0, 0x3f, 0,
    0,
    0xff, 0xd9
  ]);
}

function concatenate(...arrays) {
  const output = new Uint8Array(arrays.reduce((length, array) => length + array.length, 0));
  let offset = 0;
  for (const array of arrays) {
    output.set(array, offset);
    offset += array.length;
  }
  return output;
}

function createMockEnv() {
  const calls = [];
  const env = {
    IA: {
      async run(model, options) {
        const request = new Request("http://model.test", {
          method: "POST",
          headers: { "content-type": options.multipart.contentType },
          body: options.multipart.body,
          duplex: "half"
        });
        calls.push({ model, form: await request.formData() });
        return new Uint8Array([...PNG_SIGNATURE, 1, 2, 3]);
      }
    }
  };
  return { env, calls };
}

async function postReferenceImage(image, contentType = "image/png") {
  const form = new FormData();
  form.set("prompt", "Cambia el fondo por una playa");
  form.set("input_image_0", new Blob([image], { type: contentType }), "reference.png");
  return onRequestPost({
    request: new Request("http://local/api/generate-image", { method: "POST", body: form }),
    env: createMockEnv().env
  });
}

test("forwards a valid 512x512 PNG as input_image_0 and returns an image data URL", async () => {
  const { env, calls } = createMockEnv();
  const png = createPng(512, 512);
  const form = new FormData();
  form.set("prompt", "Cambia el fondo por una playa");
  form.set("input_image_0", new Blob([png], { type: "image/png" }), "reference.png");

  const response = await onRequestPost({
    request: new Request("http://local/api/generate-image", { method: "POST", body: form }),
    env
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.match(result.image, /^data:image\/png;base64,/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].model, "@cf/black-forest-labs/flux-2-dev");
  assert.match(calls[0].form.get("prompt"), /Cambia el fondo por una playa/);
  assert.equal(calls[0].form.get("input_image_0").type, "image/png");
  assert.deepEqual(
    new Uint8Array(await calls[0].form.get("input_image_0").arrayBuffer()),
    png
  );
});

test("forwards a JPEG with valid frame and scan markers", async () => {
  const { env, calls } = createMockEnv();
  const jpeg = createJpeg(1, 1);
  const form = new FormData();
  form.set("prompt", "Mejora la iluminación");
  form.set("input_image_0", new Blob([jpeg], { type: "image/jpeg" }), "reference.jpg");

  const response = await onRequestPost({
    request: new Request("http://local/api/generate-image", { method: "POST", body: form }),
    env
  });

  assert.equal(response.status, 200);
  assert.equal(calls[0].form.get("input_image_0").type, "image/jpeg");
  assert.deepEqual(
    new Uint8Array(await calls[0].form.get("input_image_0").arrayBuffer()),
    jpeg
  );
});

test("rejects reference images wider or taller than 512 pixels", async () => {
  for (const [width, height] of [[513, 1], [1, 513]]) {
    const response = await postReferenceImage(createPng(width, height));
    assert.equal(response.status, 400);
    assert.match((await response.json()).error, /512/);
  }
});

test("rejects an empty reference image", async () => {
  const form = new FormData();
  form.set("prompt", "Editar");
  form.set("input_image_0", new Blob([], { type: "image/png" }), "empty.png");
  const { env, calls } = createMockEnv();

  const response = await onRequestPost({
    request: new Request("http://local/api/generate-image", { method: "POST", body: form }),
    env
  });

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /vacía/);
  assert.equal(calls.length, 0);
});

test("rejects MIME types that do not match a supported image format", async () => {
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>');
  const response = await postReferenceImage(svg, "image/svg+xml");

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /JPEG, PNG o WebP/);
});

test("rejects image MIME types with invalid image contents", async () => {
  const response = await postReferenceImage(new TextEncoder().encode("not an image"));

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /válido/);
});

test("rejects reference images larger than 4 MiB", async () => {
  const response = await postReferenceImage(new Uint8Array(4 * 1024 * 1024 + 1));

  assert.equal(response.status, 400);
  assert.match((await response.json()).error, /4 MB/);
});

test("keeps JSON generation requests without a reference image unchanged", async () => {
  const { env, calls } = createMockEnv();
  const response = await onRequestPost({
    request: new Request("http://local/api/generate-image", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ prompt: "Una galaxia" })
    }),
    env
  });
  const result = await response.json();

  assert.equal(response.status, 200);
  assert.match(result.image, /^data:image\/png;base64,/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].form.has("input_image_0"), false);
});
