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

export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de generación de imágenes no está configurada." },
        { status: 500 }
      );
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return Response.json(
        { error: "La solicitud no contiene JSON válido." },
        { status: 400 }
      );
    }

    const prompt = body?.prompt;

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

    const enhancedPrompt =
      "Create a highly detailed, polished, photorealistic image. " +
      "Natural realistic lighting, accurate anatomy and proportions, " +
      "rich fine textures, sharp focus, coherent composition, " +
      "professional photography, high visual quality. " +
      "Avoid distortions, extra fingers, duplicated objects, " +
      "unwanted text, watermarks, and artificial-looking details. " +
      "User's scene: " + prompt.trim();

    const form = new FormData();
    form.append("prompt", enhancedPrompt);
    form.append("width", "1024");
    form.append("height", "768");
    form.append("steps", "25");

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
