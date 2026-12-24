
export async function onRequestGet({ request }) {
  try {
    const url = new URL(request.url);
    const query = url.searchParams.get("q");

    if (!query || query.trim().length < 2) {
      return Response.json({ images: [] });
    }

    const api = new URL("https://commons.wikimedia.org/w/api.php");

    api.searchParams.set("action", "query");
    api.searchParams.set("generator", "search");
    api.searchParams.set("gsrsearch", query.trim() + " filetype:bitmap");
    api.searchParams.set("gsrnamespace", "6");
    api.searchParams.set("gsrlimit", "4");
    api.searchParams.set("prop", "imageinfo");
    api.searchParams.set("iiprop", "url|extmetadata");
    api.searchParams.set("iiurlwidth", "900");
    api.searchParams.set("format", "json");

    const response = await fetch(api.toString(), {
      headers: {
        "Api-User-Agent": "NOVA-AI/1.0"
      }
    });

    if (!response.ok) {
      throw new Error("No se pudo buscar imágenes.");
    }

    const data = await response.json();
    const pages = Object.values(data.query?.pages || {});

    const images = pages.map(page => {
      const info = page.imageinfo?.[0];
      if (!info?.thumburl) return null;

      const metadata = info.extmetadata || {};

      const clean = value =>
        String(value || "").replace(/<[^>]*>/g, "").trim();

      return {
        title: page.title.replace(/^File:/, ""),
        image: info.thumburl,
        source: info.descriptionurl,
        artist: clean(metadata.Artist?.value),
        license: clean(metadata.LicenseShortName?.value)
      };
    }).filter(Boolean);

    return Response.json({ images });

  } catch (error) {
    return Response.json(
      { error: "No se pudieron cargar las imágenes.", images: [] },
      { status: 500 }
    );
  }
}
