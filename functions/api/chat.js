
function extractText(packet) {
  if (typeof packet === "string") return packet;

  if (!packet || typeof packet !== "object") return "";

  if (typeof packet.response === "string") return packet.response;
  if (typeof packet.token === "string") return packet.token;
  if (typeof packet.text === "string") return packet.text;

  const choice = packet.choices?.[0];

  if (typeof choice?.delta?.content === "string") {
    return choice.delta.content;
  }

  if (typeof choice?.message?.content === "string") {
    return choice.message.content;
  }

  if (typeof packet.delta?.content === "string") {
    return packet.delta.content;
  }

  return "";
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.IA) {
      return Response.json(
        { error: "La conexión de IA no está configurada." },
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

    if (!body || !Array.isArray(body.messages)) {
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

    const upstream = await env.IA.run(
      "@cf/google/gemma-4-26b-a4b-it",
      {
        messages: [
          {
            role: "system",
            content:
              "Eres Nova AI, una asistente inteligente, amable y útil. Responde en español cuando el usuario escriba en español."
          },
          ...messages
        ],
        chat_template_kwargs: {
          enable_thinking: false
        },
        stream: true
      }
    );

    if (!upstream || typeof upstream.getReader !== "function") {
      throw new Error("El modelo no devolvió un flujo válido.");
    }

    const reader = upstream.getReader();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const { readable, writable } = new TransformStream();
    const writer = writable.getWriter();

    async function processPayload(payload) {
      if (!payload || payload === "[DONE]") return;

      let packet;

      try {
        packet = JSON.parse(payload);
      } catch {
        await writer.write(
          encoder.encode(
            "data: " + JSON.stringify({ response: payload }) + "\n\n"
          )
        );
        return;
      }

      if (packet.error) {
        await writer.write(
          encoder.encode(
            "data: " + JSON.stringify({ error: String(packet.error) }) + "\n\n"
          )
        );
        return;
      }

      const text = extractText(packet);

      if (text) {
        await writer.write(
          encoder.encode(
            "data: " + JSON.stringify({ response: text }) + "\n\n"
          )
        );
      }
    }

    const pump = (async () => {
      let buffer = "";
      let dataLines = [];

      async function processLine(line) {
        if (line.endsWith("\r")) line = line.slice(0, -1);

        if (!line) {
          if (dataLines.length) {
            await processPayload(dataLines.join("\n"));
            dataLines = [];
          }
          return;
        }

        if (line.startsWith(":")) return;
        if (line.startsWith("data:")) {
          dataLines.push(line.slice(5).replace(/^ /, ""));
        }
      }

      try {
        while (true) {
          const { value, done } = await reader.read();

          if (done) break;

          buffer += decoder.decode(value, { stream: true });

          const lines = buffer.split("\n");
          buffer = lines.pop() || "";

          for (const line of lines) {
            await processLine(line);
          }
        }

        buffer += decoder.decode();
        if (buffer.trim()) {
          await processLine(buffer);
        }
        if (dataLines.length) {
          await processPayload(dataLines.join("\n"));
        }

        await writer.write(encoder.encode("data: [DONE]\n\n"));
        await writer.close();
      } catch (error) {
        console.error("NOVA stream error:", error);

        try {
          await writer.write(
            encoder.encode(
              "data: " +
              JSON.stringify({
                error: "La respuesta de NOVA se interrumpió."
              }) +
              "\n\n"
            )
          );

          await writer.close();
        } catch {}
      }
    })();

    return new Response(readable, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "no-cache, no-transform",
        "X-Content-Type-Options": "nosniff"
      }
    });

  } catch (error) {
    console.error("NOVA chat error:", error);

    return Response.json(
      {
        error: "No pude conectar con NOVA AI. Inténtalo de nuevo."
      },
      { status: 500 }
    );
  }
}
