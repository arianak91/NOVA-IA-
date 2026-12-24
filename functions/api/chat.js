export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de IA no está configurada." },
        { status: 500 }
      );
    }

    const body = await request.json();
    if (!Array.isArray(body.messages)) {
      return Response.json(
        { error: "No se recibieron mensajes válidos." },
        { status: 400 }
      );
    }

    const messages = body.messages
      .filter(m =>
        ["user", "assistant"].includes(m.role) &&
        typeof m.content === "string"
      )
      .slice(-10);

    if (!messages.length) {
      return Response.json(
        { error: "Escribe un mensaje primero." },
        { status: 400 }
      );
    }

    const stream = await env.IA.run(
      "@cf/google/gemma-4-26b-a4b-it",
      {
        messages: [
          {
            role: "system",
            content: "Eres Nova AI, una asistente inteligente, amable y útil. Responde en español cuando el usuario escriba en español."
          },
          ...messages
        ],
        chat_template_kwargs: { enable_thinking: false },
        stream: true
      }
    );

    if (!stream || typeof stream.getReader !== "function") {
      throw new Error("El modelo no devolvió un flujo de texto.");
    }

    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Content-Type-Options": "nosniff"
      }
    });
  } catch (error) {
    return Response.json(
      { error: "No pude conectar con Nova AI. Inténtalo de nuevo." },
      { status: 500 }
    );
  }
}
