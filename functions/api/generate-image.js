
export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de generación de imágenes no está configurada." },
        { status: 500 }
      );
    }

    const body = await request.json();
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

    const result = await env.IA.run(
      "@cf/black-forest-labs/flux-1-schnell",
      {
        prompt: prompt.trim()
      }
    );

    if (!result?.image) {
      throw new Error("No se recibió ninguna imagen.");
    }

    return Response.json({
      image: `data:image/jpeg;base64,${result.image}`
    });

  } catch (error) {
    return Response.json(
      { error: "No pude generar la imagen. Inténtalo de nuevo." },
      { status: 500 }
    );
  }
}
