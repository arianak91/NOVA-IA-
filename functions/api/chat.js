const MODEL = "gemini-3.5-flash-lite";
const SYSTEM_INSTRUCTION =
  "Eres Nova AI, una asistente inteligente, amable y útil. Responde en español cuando el usuario escriba en español.";

function getGeminiError(payload, status) {
  const error = payload?.error;
  const message = typeof error?.message === "string" ? error.message : "";
  const errorStatus = typeof error?.status === "string" ? error.status : "";
  const reasons = Array.isArray(error?.details)
    ? error.details.map(detail => detail?.reason).filter(Boolean)
    : [];

  if (
    status === 429 ||
    errorStatus === "RESOURCE_EXHAUSTED" ||
    reasons.some(reason => /quota|rate.?limit/i.test(String(reason)))
  ) {
    return "Gemini alcanzó el límite de uso o la cuota disponible. Inténtalo más tarde.";
  }

  if (
    status === 401 ||
    /api key not valid|invalid api key|api_key_invalid/i.test(message)
  ) {
    return "La clave GEMINI_API_KEY no es válida. Comprueba la configuración del servidor.";
  }

  if (status === 403) {
    return "La clave GEMINI_API_KEY no tiene permiso para usar Gemini.";
  }

  return "Gemini no pudo completar la solicitud. Inténtalo de nuevo.";
}

function getGeminiErrorDetails(payload, httpStatus, apiKey, messages) {
  const error = payload?.error;
  let message = typeof error?.message === "string" ? error.message : "";
  const errorStatus =
    typeof error?.status === "string" && /^[A-Z][A-Z0-9_]{0,63}$/.test(error.status)
      ? error.status
      : undefined;

  if (apiKey) message = message.split(apiKey).join("[REDACTED]");
  for (const item of messages) {
    if (item.content) message = message.split(item.content).join("[REDACTED]");
  }
  message = message
    .replace(
      /\b(authorization|x-goog-api-key)\s*[:=]\s*(?:bearer\s+)?(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi,
      "$1: [REDACTED]"
    )
    .replace(/\bBearer\s+[^\s,;'"`]+/gi, "Bearer [REDACTED]")
    .replace(/\bAIza[0-9A-Za-z_-]{20,}\b/g, "[REDACTED]")
    .replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, "[REDACTED]")
    .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, "[REDACTED]");

  return {
    httpStatus,
    errorCode: Number.isInteger(error?.code) ? error.code : undefined,
    errorStatus,
    message: message.slice(0, 500) || undefined
  };
}

function getGeminiDiagnostic(payload, httpStatus, apiKey, messages, errorStatus = httpStatus) {
  const details = getGeminiErrorDetails(payload, httpStatus, apiKey, messages);
  const code = details.errorCode ?? "unavailable";
  const status = details.errorStatus ? `; estado ${details.errorStatus}` : "";
  const message = details.message || "Gemini no devolvió un mensaje de error.";

  return `${getGeminiError(payload, errorStatus)} [diagnóstico Gemini: HTTP ${httpStatus}; código ${code}${status}]: ${message}`;
}

function extractText(packet) {
  const parts = packet?.candidates?.[0]?.content?.parts;
  if (!Array.isArray(parts)) return "";

  return parts
    .map(part => typeof part?.text === "string" ? part.text : "")
    .join("");
}

export async function onRequestPost({ request, env }) {
  try {
    if (!env.GEMINI_API_KEY) {
      return Response.json(
        { error: "La clave GEMINI_API_KEY no está configurada." },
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

    const controller = new AbortController();
    let reader;
    let cancelled = false;
    const abortUpstream = () => {
      cancelled = true;
      controller.abort(request.signal.reason);
      if (reader) {
        void reader.cancel(request.signal.reason).catch(() => {});
      }
    };
    if (request.signal.aborted) {
      abortUpstream();
    } else {
      request.signal.addEventListener("abort", abortUpstream, { once: true });
    }

    let upstream;
    try {
      upstream = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${MODEL}:streamGenerateContent?alt=sse`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-goog-api-key": env.GEMINI_API_KEY
          },
          body: JSON.stringify({
            systemInstruction: {
              parts: [{ text: SYSTEM_INSTRUCTION }]
            },
            contents: messages.map(message => ({
              role: message.role === "assistant" ? "model" : "user",
              parts: [{ text: message.content }]
            }))
          }),
          signal: controller.signal
        }
      );
    } catch (error) {
      request.signal.removeEventListener("abort", abortUpstream);
      if (request.signal.aborted) {
        return new Response(null, { status: 499 });
      }
      console.error("NOVA Gemini connection error:", error);
      return Response.json(
        { error: "No pude conectar con NOVA AI. Inténtalo de nuevo." },
        { status: 502 }
      );
    }

    if (!upstream.ok) {
      request.signal.removeEventListener("abort", abortUpstream);
      let payload = null;
      try {
        payload = await upstream.json();
      } catch {
        // Use the HTTP status if Gemini returned a non-JSON error response.
      }
      console.error(
        "NOVA Gemini API error:",
        getGeminiErrorDetails(payload, upstream.status, env.GEMINI_API_KEY, messages)
      );
      return Response.json(
        {
          error: getGeminiDiagnostic(
            payload,
            upstream.status,
            env.GEMINI_API_KEY,
            messages
          )
        },
        { status: 502 }
      );
    }

    if (!upstream.body) {
      request.signal.removeEventListener("abort", abortUpstream);
      console.error("NOVA Gemini API error: response body is missing");
      return Response.json(
        { error: "Gemini no devolvió una respuesta válida." },
        { status: 502 }
      );
    }

    reader = upstream.body.getReader();
    const encoder = new TextEncoder();
    const decoder = new TextDecoder();

    const readable = new ReadableStream({
      start(streamController) {
        const send = data => {
          if (!cancelled) {
            streamController.enqueue(
              encoder.encode(`data: ${JSON.stringify(data)}\n\n`)
            );
          }
        };

        const pump = async () => {
          let buffer = "";
          let dataLines = [];
          let streamError = null;

          const processPayload = payload => {
            if (!payload || payload === "[DONE]") return;

            let packet;
            try {
              packet = JSON.parse(payload);
            } catch {
              streamError = "Gemini devolvió una respuesta no válida.";
              throw new Error("Gemini devolvió un fragmento SSE no válido.");
            }

            if (packet.error) {
              const geminiStatus = Number.isInteger(packet.error.code)
                ? packet.error.code
                : 502;
              streamError = getGeminiDiagnostic(
                { error: packet.error },
                upstream.status,
                env.GEMINI_API_KEY,
                messages,
                geminiStatus
              );
              console.error(
                "NOVA Gemini stream API error:",
                getGeminiErrorDetails(
                  { error: packet.error },
                  upstream.status,
                  env.GEMINI_API_KEY,
                  messages
                )
              );
              throw new Error("Gemini devolvió un error durante el streaming.");
            }

            const text = extractText(packet);
            if (text) send({ response: text });
          };

          const processLine = line => {
            if (line.endsWith("\r")) line = line.slice(0, -1);
            if (!line) {
              if (dataLines.length) {
                processPayload(dataLines.join("\n"));
                dataLines = [];
              }
            } else if (line.startsWith("data:")) {
              dataLines.push(line.slice(5).replace(/^ /, ""));
            }
          };

          try {
            while (!cancelled) {
              const { value, done } = await reader.read();
              if (done) break;

              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split("\n");
              buffer = lines.pop() || "";
              for (const line of lines) processLine(line);
            }

            buffer += decoder.decode();
            if (buffer) processLine(buffer);
            if (dataLines.length) processPayload(dataLines.join("\n"));

            if (!cancelled) {
              streamController.enqueue(encoder.encode("data: [DONE]\n\n"));
              streamController.close();
            }
          } catch (error) {
            if (!cancelled) {
              console.error("NOVA stream error:", error);
              send({
                error: streamError || "La respuesta de NOVA se interrumpió."
              });
              streamController.close();
            }
          } finally {
            request.signal.removeEventListener("abort", abortUpstream);
          }
        };

        void pump();
      },
      async cancel(reason) {
        cancelled = true;
        controller.abort(reason);
        request.signal.removeEventListener("abort", abortUpstream);
        try {
          await reader.cancel(reason);
        } catch {
          // The upstream may already have been aborted.
        }
      }
    });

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
