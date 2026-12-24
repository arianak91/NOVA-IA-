
async function searchOpenverse(query) {
  const url = new URL("https://api.openverse.org/v1/images/");

  url.searchParams.set("q", query);
  url.searchParams.set("page_size", "4");
  url.searchParams.set("mature", "false");

  const response = await fetch(url.toString());

  if (!response.ok) {
    throw new Error("Openverse HTTP " + response.status);
  }

  const data = await response.json();

  return (data.results || [])
    .filter(item => item.thumbnail && item.foreign_landing_url)
    .map(item => ({
      title: item.title || "Imagen",
      image: item.thumbnail,
      source: item.foreign_landing_url,
      artist: item.creator || "Autor no indicado",
      license: item.license || "Consultar licencia",
      provider: "Openverse"
    }));
}

async function searchWikimedia(query) {
  const url = new URL("https://commons.wikimedia.org/w/api.php");

  url.searchParams.set("action", "query");
  url.searchParams.set("generator", "search");
  url.searchParams.set("gsrsearch", query + " filetype:bitmap");
  url.searchParams.set("gsrnamespace", "6");
  url.searchParams.set("gsrlimit", "4");
  url.searchParams.set("prop", "imageinfo");
  url.searchParams.set("iiprop", "url|extmetadata");
  url.searchParams.set("iiurlwidth", "900");
  url.searchParams.set("format", "json");

  const response = await fetch(url.toString(), {
    headers: {
      "User-Agent": "NOVA-AI/1.0 (https://nova-ia-22d.pages.dev)"
    }
  });

  if (!response.ok) {
    throw new Error("Wikimedia HTTP " + response.status);
  }

  const data = await response.json();
  const pages = Object.values(data.query?.pages || {});

  return pages.map(page => {
    const info = page.imageinfo?.[0];
    if (!info?.thumburl) return null;

    const metadata = info.extmetadata || {};

    const clean = value =>
      String(value || "").replace(/<[^>]*>/g, "").trim();

    return {
      title: page.title.replace(/^File:/, ""),
      image: info.thumburl,
      source: info.descriptionurl,
      artist: clean(metadata.Artist?.value) || "Autor no indicado",
      license: clean(metadata.LicenseShortName?.value) || "Consultar licencia",
      provider: "Wikimedia Commons"
    };
  }).filter(Boolean);
}

export async function onRequestGet({ request }) {
  const url = new URL(request.url);
  const query = (url.searchParams.get("q") || "").trim();

  if (query.length < 2) {
    return Response.json({ images: [] });
  }

  if (query.length > 150) {
    return Response.json({
      error: "La búsqueda es demasiado larga.",
      images: []
    }, { status: 400 });
  }

  try {
    const images = await searchOpenverse(query);

    if (images.length) {
      return Response.json({
        provider: "Openverse",
        images
      });
    }
  } catch (error) {
    // Si Openverse falla, intentamos Wikimedia.
  }

  try {
    const images = await searchWikimedia(query);

    if (images.length) {
      return Response.json({
        provider: "Wikimedia Commons",
        images
      });
    }
  } catch (error) {
    // Los dos buscadores fallaron.
  }

  return Response.json({
    provider: null,
    images: [],
    message: "No encontramos imágenes en este momento."
  });
}
