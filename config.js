// Forbindelse til den fælles database (Supabase).
// Står felterne tomme, gemmes alt kun på den enhed, man bruger.
// Nøglen her er Supabases offentlige "anon/publishable" nøgle. Den må gerne stå her,
// fordi databasen selv kun lukker jeres to e-mailadresser ind.
// Læg ALDRIG "service_role"/"secret"-nøglen her.
// Prøve 15. dec. 2026: appen peger på databasen på Hans' egen server.
// Nøglen nedenfor er den offentlige anon-nøgle. Databasen lukker kun medlemmer ind.
window.MEDICIN_CONFIG = {
  supabaseUrl: 'https://supabase.hrc-fotos.dk',
  supabaseAnonKey: 'eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9.eyJpc3MiOiJzdXBhYmFzZSIsImlhdCI6MTc5NzI3NzkyMCwiZXhwIjo0OTUyOTUxNTIwLCJyb2xlIjoiYW5vbiJ9.wQHGSy0u0Y345uqZ5PuAK5sxhxH0DQcLeXolGRH2zXw',
  // Offentlig nøgle til push-beskeder (VAPID). Den private del ligger kun i Supabase.
  vapidPublicKey: 'BM1jhS2YWMTuLKzxt6UrEf86gayIhmeKx6FgdOJyL2ZQHyrewiIBmadjpm0ilSmkYTNf8QvjLE29Lw2T3JrIzb4',
};
