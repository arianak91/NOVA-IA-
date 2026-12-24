
export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de visión no está configurada." },
        { status: 500 }
      );
    }

    const body = await request.json();
    const { image, prompt } = body;

    if (typeof image !== "string" ||
        !/^data:image\/(jpeg|png|webp);base64,/.test(image)) {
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

    const reply =
      result?.response ||
      result?.choices?.[0]?.message?.content;

    if (!reply || typeof reply !== "string") {
      throw new Error("El modelo no devolvió una respuesta válida.");
    }

    return Response.json({ reply });

  } catch (error) {
    return Response.json(
      { error: "No pude analizar la imagen. Inténtalo de nuevo." },
      { status: 500 }
    );
  }
}
