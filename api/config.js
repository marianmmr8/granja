module.exports = (request, response) => {
  const url = process.env.SUPABASE_URL
    || process.env.NEXT_PUBLIC_SUPABASE_URL;
  const anonKey = process.env.SUPABASE_ANON_KEY
    || process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

  response.setHeader("Content-Type", "application/javascript; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");

  if (!url || !anonKey) {
    response.status(500).send(
      "window.SUPABASE_CONFIG={url:\"\",anonKey:\"\"};"
      + "console.error(\"Faltan SUPABASE_URL y SUPABASE_ANON_KEY en Vercel.\");"
    );
    return;
  }

  const config = JSON.stringify({ url, anonKey });
  response.status(200).send(`window.SUPABASE_CONFIG=${config};`);
};
