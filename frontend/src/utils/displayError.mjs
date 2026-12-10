export function displayError(error, fallback = "Operația a eșuat. Încearcă din nou.") {
    const message = String(error?.message ?? error ?? "");
    const code = String(error?.code ?? error?.status ?? "");
    if (code === "23503" || /foreign key/i.test(message))
        return "Există înregistrări asociate. Poți arhiva elementul pentru a păstra istoricul.";
    if (/42501|401|403/.test(code) || /permission|row.level security|jwt/i.test(message))
        return "Accesul a fost refuzat. Verifică sesiunea și firma selectată.";
    if (/overpass/i.test(message))
        return "Datele de infrastructură sunt temporar indisponibile. Reîncearcă OSM din panoul de procesare.";
    if (/dynamically imported|chunk/i.test(message))
        return "Funcția nu s-a încărcat. Reîncarcă pagina și încearcă din nou.";
    if (/fetch|network|timeout/i.test(message))
        return "Conexiunea a fost întreruptă. Verifică rețeaua și reîncearcă.";
    return fallback;
}
