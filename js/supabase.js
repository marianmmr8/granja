(function () {
  const config = window.SUPABASE_CONFIG || {};
  if (!config.url || !config.anonKey || !window.supabase) {
    window.GranjaSupabase = { configured: false, client: null };
    return;
  }

  window.GranjaSupabase = {
    configured: true,
    client: window.supabase.createClient(config.url, config.anonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true
      }
    })
  };
})();
