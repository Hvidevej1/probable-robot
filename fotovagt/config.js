// Forbindelse til Fotovagts database (Supabase).
// Står felterne tomme (eller åbnes appen med ?demo i adressen), kører den i DEMO-tilstand: alt gemmes
// kun i denne browser, med opdigtede fotografer og hændelser.
// Nøglen her er Supabases offentlige "anon/publishable" nøgle og må gerne stå her.
// Læg ALDRIG "service_role"/"secret"-nøglen her.
window.FOTOVAGT_CONFIG = {
  supabaseUrl: 'https://uhhfqojbbslfcivykcxx.supabase.co',
  supabaseAnonKey: 'sb_publishable_D84e4lonQrNoNu171hEl4w_LzoFkYLE',
  // Offentlig nøgle til push hentes fra databasen (push_noegle). Kan sættes her, hvis den skal låses fast.
  vapidPublicKey: '',
  // Hvor kortet starter (midt i Danmark) og zoom
  kortCenter: [56.1, 10.6],
  kortZoom: 7,
  // Google AdSense på døgnrapporten (doegn.html). Tomt = ingen annoncer.
  // Annoncer vises KUN når siden åbnes direkte (vagt.hrc-fotos.dk/doegn.html) – ikke i iframe på hrc-fotos.dk
  // (der sættes annoncer op i WordPress i stedet). Se "AdSense" i README.md for trin-for-trin.
  //
  // klient:  Publisher-id fra AdSense → Konto → Kontooplysninger, med "ca-" foran (ca-pub-…).
  // pladser: data-ad-slot-numre fra de to annonceenheder (Display, responsiv): top under overskriften, liste mellem hændelser.
  // Husk: ads.txt i denne mappe (pub-… UDEN "ca-"), og GDPR-samtykke under Privatliv og beskeder i AdSense.
  adsense: { klient: 'ca-pub-6366016352617005', pladser: { top: '', liste: '' } },
};
