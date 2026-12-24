
export async function onRequestGet({ request, env }) {
  try {
    const url = new URL(request.url);
    const query = (url.searchParams.get("q") || "").trim();

    if (query.length < 2) {
      return Response.json({ images: [] });
    }

    if (!env.SEARLO_API_KEY) {
      return Response.json(
        { error: "Falta configurar la clave de Searlo.", images: [] },
        { status: 500 }
      );
    }

    const apiUrl = new URL(
      "https://api.searlo.tech/api/v1/search/images"
    );

    apiUrl.searchParams.set("q", query);
    apiUrl.searchParams.set("limit", "6");
    apiUrl.searchParams.set("gl", "us");
    apiUrl.searchParams.set("hl", "es");
    apiUrl.searchParams.set("imgType", "photo");

    const response = await fetch(apiUrl.toString(), {
      headers: {
        "x-api-key": env.SEARLO_API_KEY
      }
    });

    const data = await response.json();

    if (!response.ok) {
      return Response.json(
        {
          error: "Error en Searlo: " +
            (data.message || data.error || response.status),
          images: []
        },
        { status: response.status }
      );
    }

    const images = (data.images || [])
      .map(item => ({
        title: item.title || item.alt || "Imagen",
        image: item.thumbnailUrl || item.imageUrl,
        fullImage: item.imageUrl || item.thumbnailUrl,
        source: item.sourceUrl || item.link || "",
        domain: item.source || item.domain || ""
      }))
      .filter(item => item.image);

    return Response.json({
      provider: "Searlo",
      images
    });

  } catch (error) {
    return Response.json(
      {
        error: "No se pudieron buscar imágenes.",
        images: []
      },
      { status: 500 }
    );
  }
}
