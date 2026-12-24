
async function searchOpenverse(query) {
  const url = new URL("https://api.openverse.org/v1/images/");
  url.searchParams.set("q", query);
  url.searchParams.set("page_size", "4");
  url.searchParams.set("mature", "false");

  const response = await fetch(url.toString());

  if (!response.ok) {
    throw new Error("HTTP " + response.status + ": " +
      (await response.text()).slice(0, 250));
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
      "User-Agent": "NOVA-AI/1.0"
    }
  });

  if (!response.ok) {
    throw new Error("HTTP " + response.status + ": " +
      (await response.text()).slice(0, 250));
  }

  const data = await response.json();

  if (data.error) {
    throw new Error(data.error.info || "Error de Wikimedia");
  }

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

  const errors = [];

  try {
    const images = await searchOpenverse(query);

    if (images.length) {
      return Response.json({
        provider: "Openverse",
        images
      });
    }

    errors.push("Openverse: búsqueda sin resultados.");
  } catch (error) {
    errors.push("Openverse: " + error.message);
  }

  try {
    const images = await searchWikimedia(query);

    if (images.length) {
      return Response.json({
        provider: "Wikimedia Commons",
        images
      });
    }

    errors.push("Wikimedia: búsqueda sin resultados.");
  } catch (error) {
    errors.push("Wikimedia: " + error.message);
  }

  return Response.json({
    provider: null,
    images: [],
    diagnostics: errors
  });
}
