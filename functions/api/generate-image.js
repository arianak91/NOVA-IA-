async function imageDataUrl(result) {
  let image = result?.image ?? result;
  let contentType = "image/jpeg";

  if (typeof image === "string") {
    if (image.startsWith("data:image/")) return image;
    if (image.startsWith("iVBORw0KGgo")) contentType = "image/png";
    else if (image.startsWith("UklGR")) contentType = "image/webp";
    return `data:${contentType};base64,${image}`;
  }

  if (image instanceof Response) {
    const responseType = image.headers.get("content-type")?.split(";")[0];
    if (/^image\/(jpeg|png|webp)$/i.test(responseType || "")) {
      contentType = responseType.toLowerCase();
    }
    image = await image.arrayBuffer();
  } else if (image instanceof ReadableStream) {
    image = await new Response(image).arrayBuffer();
  }

  const bytes = image instanceof ArrayBuffer
    ? new Uint8Array(image)
    : ArrayBuffer.isView(image)
      ? new Uint8Array(image.buffer, image.byteOffset, image.byteLength)
      : null;

  if (!bytes?.length) return "";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    contentType = "image/png";
  } else if (
    bytes[0] === 0x52 && bytes[1] === 0x49 &&
    bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 &&
    bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    contentType = "image/webp";
  }

  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 0x8000));
  }

  return `data:${contentType};base64,${btoa(binary)}`;
}

const MAX_REFERENCE_IMAGE_BYTES = 4 * 1024 * 1024;
const MAX_REFERENCE_IMAGE_DIMENSION = 512;
const CRC32_TABLE = Array.from({ length: 256 }, (_, value) => {
  let crc = value;
  for (let bit = 0; bit < 8; bit++) {
    crc = crc & 1 ? 0xedb88320 ^ (crc >>> 1) : crc >>> 1;
  }
  return crc >>> 0;
});

function readUint32BE(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .getUint32(offset);
}

function readUint32LE(bytes, offset) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    .getUint32(offset, true);
}

function crc32(bytes, start, end) {
  let crc = 0xffffffff;
  for (let offset = start; offset < end; offset++) {
    crc = CRC32_TABLE[(crc ^ bytes[offset]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngImageInfo(bytes) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (bytes.length < 45 || !signature.every((value, index) => bytes[index] === value)) {
    return null;
  }

  let offset = 8;
  let width;
  let height;
  let hasImageData = false;
  while (offset + 12 <= bytes.length) {
    const length = readUint32BE(bytes, offset);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + 4;
    if (chunkEnd > bytes.length) return null;

    const type = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (readUint32BE(bytes, dataEnd) !== crc32(bytes, offset + 4, dataEnd)) return null;

    if (offset === 8) {
      if (type !== "IHDR" || length !== 13) return null;
      width = readUint32BE(bytes, dataStart);
      height = readUint32BE(bytes, dataStart + 4);
      const bitDepth = bytes[dataStart + 8];
      const colorType = bytes[dataStart + 9];
      const validDepths = {
        0: [1, 2, 4, 8, 16],
        2: [8, 16],
        3: [1, 2, 4, 8],
        4: [8, 16],
        6: [8, 16]
      };
      if (
        !width ||
        !height ||
        !validDepths[colorType]?.includes(bitDepth) ||
        bytes[dataStart + 10] !== 0 ||
        bytes[dataStart + 11] !== 0 ||
        bytes[dataStart + 12] > 1
      ) {
        return null;
      }
    } else if (type === "IHDR") {
      return null;
    }

    if (type === "IDAT") {
      if (!length) return null;
      hasImageData = true;
    }
    if (type === "IEND") {
      if (length !== 0 || !hasImageData || chunkEnd !== bytes.length) return null;
      return { type: "image/png", width, height };
    }
    offset = chunkEnd;
  }
  return null;
}

function jpegImageInfo(bytes) {
  if (bytes.length < 12 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;

  const frameMarkers = new Set([
    0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7,
    0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf
  ]);
  let width;
  let height;
  let hasFrame = false;
  let hasScan = false;
  let offset = 2;

  while (offset < bytes.length) {
    if (bytes[offset] !== 0xff) return null;
    while (bytes[offset] === 0xff) offset++;
    const marker = bytes[offset++];
    if (marker === 0xd9) {
      return hasFrame && hasScan ? { type: "image/jpeg", width, height } : null;
    }
    if (marker === 0xd8 || marker === 0x00) return null;
    if (marker === 0x01) continue;
    if (offset + 2 > bytes.length) return null;

    const segmentLength = (bytes[offset] << 8) | bytes[offset + 1];
    const segmentEnd = offset + segmentLength;
    if (segmentLength < 2 || segmentEnd > bytes.length) return null;

    if (frameMarkers.has(marker)) {
      if (segmentLength < 8) return null;
      height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      const components = bytes[offset + 7];
      if (!width || !height || !components || segmentLength < 8 + 3 * components) {
        return null;
      }
      hasFrame = true;
    }

    if (marker !== 0xda) {
      offset = segmentEnd;
      continue;
    }

    const scanComponents = bytes[offset + 2];
    if (
      !hasFrame ||
      !scanComponents ||
      segmentLength < 6 + 2 * scanComponents
    ) {
      return null;
    }
    hasScan = true;
    offset = segmentEnd;
    let hasScanData = false;
    while (offset < bytes.length) {
      if (bytes[offset] !== 0xff) {
        hasScanData = true;
        offset++;
        continue;
      }
      const markerStart = offset++;
      while (bytes[offset] === 0xff) offset++;
      if (offset >= bytes.length) return null;
      const scanMarker = bytes[offset];
      if (scanMarker === 0x00 || (scanMarker >= 0xd0 && scanMarker <= 0xd7)) {
        hasScanData = true;
        offset++;
        continue;
      }
      if (!hasScanData) return null;
      offset = markerStart;
      break;
    }
    if (!hasScanData) return null;
  }
  return null;
}

function webpImageInfo(bytes) {
  if (
    bytes.length < 26 ||
    String.fromCharCode(...bytes.subarray(0, 4)) !== "RIFF" ||
    String.fromCharCode(...bytes.subarray(8, 12)) !== "WEBP" ||
    readUint32LE(bytes, 4) !== bytes.length - 8
  ) {
    return null;
  }

  let offset = 12;
  let width;
  let height;
  let hasImageChunk = false;
  while (offset + 8 <= bytes.length) {
    const type = String.fromCharCode(...bytes.subarray(offset, offset + 4));
    const length = readUint32LE(bytes, offset + 4);
    const dataStart = offset + 8;
    const dataEnd = dataStart + length;
    const chunkEnd = dataEnd + (length & 1);
    if (chunkEnd > bytes.length) return null;

    if (type === "VP8X") {
      if (length < 10) return null;
      width = 1 + bytes[dataStart + 4] +
        (bytes[dataStart + 5] << 8) +
        (bytes[dataStart + 6] << 16);
      height = 1 + bytes[dataStart + 7] +
        (bytes[dataStart + 8] << 8) +
        (bytes[dataStart + 9] << 16);
    } else if (type === "VP8 ") {
      if (
        length < 11 ||
        (bytes[dataStart] & 1) !== 0 ||
        bytes[dataStart + 3] !== 0x9d ||
        bytes[dataStart + 4] !== 0x01 ||
        bytes[dataStart + 5] !== 0x2a
      ) {
        return null;
      }
      const frameWidth = ((bytes[dataStart + 7] << 8) | bytes[dataStart + 6]) & 0x3fff;
      const frameHeight = ((bytes[dataStart + 9] << 8) | bytes[dataStart + 8]) & 0x3fff;
      if (!width) width = frameWidth;
      if (!height) height = frameHeight;
      hasImageChunk = frameWidth > 0 && frameHeight > 0;
    } else if (type === "VP8L") {
      if (
        length < 6 ||
        bytes[dataStart] !== 0x2f ||
        (bytes[dataStart + 4] & 0xe0) !== 0
      ) {
        return null;
      }
      const frameWidth = 1 + bytes[dataStart + 1] +
        ((bytes[dataStart + 2] & 0x3f) << 8);
      const frameHeight = 1 + (bytes[dataStart + 2] >> 6) +
        (bytes[dataStart + 3] << 2) +
        ((bytes[dataStart + 4] & 0x0f) << 10);
      if (!width) width = frameWidth;
      if (!height) height = frameHeight;
      hasImageChunk = true;
    }
    offset = chunkEnd;
  }

  if (offset !== bytes.length || !hasImageChunk || !width || !height) return null;
  return { type: "image/webp", width, height };
}

function referenceImageInfo(bytes) {
  if (bytes[0] === 0x89) return pngImageInfo(bytes);
  if (bytes[0] === 0xff) return jpegImageInfo(bytes);
  if (
    bytes.length >= 12 &&
    String.fromCharCode(...bytes.subarray(0, 4)) === "RIFF"
  ) {
    return webpImageInfo(bytes);
  }
  return null;
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de generación de imágenes no está configurada." },
        { status: 500 }
      );
    }

    let prompt;
    let inputImage;
    if (request.headers.get("content-type")?.includes("multipart/form-data")) {
      let submitted;
      try {
        submitted = await request.formData();
      } catch {
        return Response.json(
          { error: "La solicitud de edición no contiene datos válidos." },
          { status: 400 }
        );
      }
      prompt = submitted.get("prompt");
      const image = submitted.get("input_image_0");
      if (!(image instanceof Blob) || !image.size) {
        return Response.json(
          { error: "La imagen de referencia está vacía o no se pudo leer." },
          { status: 400 }
        );
      }
      if (image.size > MAX_REFERENCE_IMAGE_BYTES) {
        return Response.json(
          { error: "La imagen de referencia no puede superar los 4 MB." },
          { status: 400 }
        );
      }
      const bytes = new Uint8Array(await image.arrayBuffer());
      const info = referenceImageInfo(bytes);
      if (
        !info ||
        info.type !== image.type.toLowerCase() ||
        !["image/jpeg", "image/png", "image/webp"].includes(image.type.toLowerCase())
      ) {
        return Response.json(
          { error: "La imagen de referencia debe ser un archivo JPEG, PNG o WebP válido." },
          { status: 400 }
        );
      }
      if (
        info.width > MAX_REFERENCE_IMAGE_DIMENSION ||
        info.height > MAX_REFERENCE_IMAGE_DIMENSION
      ) {
        return Response.json(
          { error: "La imagen de referencia no puede superar 512 × 512 píxeles." },
          { status: 400 }
        );
      }
      inputImage = { type: info.type, bytes: bytes.buffer };
    } else {
      let body;
      try {
        body = await request.json();
      } catch {
        return Response.json(
          { error: "La solicitud no contiene JSON válido." },
          { status: 400 }
        );
      }
      prompt = body?.prompt;
    }

    if (typeof prompt !== "string" || !prompt.trim()) {
      return Response.json(
        { error: "Escribe una descripción para crear la imagen." },
        { status: 400 }
      );
    }

    if (prompt.length > 2000) {
      return Response.json(
        { error: "La descripción es demasiado larga." },
        { status: 400 }
      );
    }

    const modelPrompt = inputImage
      ? "Edit the provided image according to these instructions. Preserve the main subject and composition unless the instructions request a change. Instructions: " + prompt.trim()
      : "Create a highly detailed, polished, photorealistic image. " +
        "Natural realistic lighting, accurate anatomy and proportions, " +
        "rich fine textures, sharp focus, coherent composition, " +
        "professional photography, high visual quality. " +
        "Avoid distortions, extra fingers, duplicated objects, " +
        "unwanted text, watermarks, and artificial-looking details. " +
        "User's scene: " + prompt.trim();

    const form = new FormData();
    form.append("prompt", modelPrompt);
    form.append("width", "1024");
    form.append("height", "768");
    form.append("steps", "25");
    if (inputImage) {
      const extension = inputImage.type === "image/png"
        ? "png"
        : inputImage.type === "image/webp"
          ? "webp"
          : "jpg";
      form.append(
        "input_image_0",
        new Blob([inputImage.bytes], { type: inputImage.type }),
        "input-image." + extension
      );
    }

    const formRequest = new Request("http://dummy", {
      method: "POST",
      body: form
    });

    const result = await env.IA.run(
      "@cf/black-forest-labs/flux-2-dev",
      {
        multipart: {
          body: formRequest.body,
          contentType: formRequest.headers.get("content-type") || "multipart/form-data"
        }
      }
    );

    const image = await imageDataUrl(result);

    if (!image) {
      throw new Error("No se recibió ninguna imagen.");
    }

    return Response.json({ image });
  } catch (error) {
    console.error("NOVA image generation error:", error);
    return Response.json(
      { error: "No pude generar la imagen. Inténtalo de nuevo." },
      { status: 500 }
    );
  }
}
