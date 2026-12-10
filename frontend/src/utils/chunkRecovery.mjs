export function recoverChunk(error, storage, reload) {
    if (!/dynamically imported|module script|loading chunk|preload css/i.test(String(error?.message ?? error))) return false;
    const key = "floodlens.chunk-reload:" + String(error?.message ?? error);
    try {
        if (storage.getItem(key)) return false;
        storage.setItem(key, "1");
    } catch { return false; }
    reload();
    return true;
}
