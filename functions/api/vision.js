
export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de visión no está configurada." },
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

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json(
        { error: "La solicitud no contiene una imagen válida." },
        { status: 400 }
      );
    }

    const { image, prompt } = body;
    const imageMatch = typeof image === "string"
      ? image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i)
      : null;

    if (!imageMatch || imageMatch[2].length % 4 !== 0) {
      return Response.json(
        { error: "La imagen no es válida." },
        { status: 400 }
      );
    }

    if (image.length > 10 * 1024 * 1024) {
      return Response.json(
        { error: "La imagen es demasiado grande." },
        { status: 413 }
      );
    }

    const imageType = imageMatch[1].toLowerCase();
    const prefix = atob(imageMatch[2].slice(0, 16));
    const isJpeg = imageType === "jpeg" &&
      prefix.charCodeAt(0) === 0xff &&
      prefix.charCodeAt(1) === 0xd8 &&
      prefix.charCodeAt(2) === 0xff;
    const isPng = imageType === "png" &&
      prefix.slice(0, 8) === "\x89PNG\r\n\x1a\n";
    const isWebp = imageType === "webp" &&
      prefix.slice(0, 4) === "RIFF" &&
      prefix.slice(8, 12) === "WEBP";

    if (!isJpeg && !isPng && !isWebp) {
      return Response.json(
        { error: "El contenido no coincide con el formato de la imagen." },
        { status: 400 }
      );
    }

    const question =
      typeof prompt === "string" && prompt.trim()
        ? prompt.trim().slice(0, 4000)
        : "Describe esta imagen detalladamente.";

    const result = await env.IA.run(
      "@cf/qwen/qwen3.8-27b",
      {
        messages: [
          {
            role: "system",
            content: "Eres NOVA Vision, el sistema visual de NOVA AI. Analiza imágenes con atención, lee textos visibles, identifica objetos y explica lo que observas. Responde en español. Si algo no se distingue, dilo claramente. Nunca inventes detalles."
          },
          {
            role: "user",
            content: [
              { type: "text", text: question },
              {
                type: "image_url",
                image_url: { url: image }
              }
            ]
          }
        ],
        max_completion_tokens: 1200,
        reasoning_effort: "low"
      }
    );

    const content = result?.choices?.[0]?.message?.content;
    const reply = typeof result?.response === "string"
      ? result.response
      : typeof content === "string"
        ? content
        : Array.isArray(content)
          ? content
            .filter(part => typeof part?.text === "string")
            .map(part => part.text)
            .join("")
          : "";

    if (!reply || typeof reply !== "string") {
      throw new Error("El modelo no devolvió una respuesta válida.");
    }

    return Response.json({ reply });

  } catch (error) {
    console.error("NOVA vision error:", error);
    return Response.json(
      { error: "No pude analizar la imagen. Inténtalo de nuevo." },
      { status: 500 }
    );
  }
}
