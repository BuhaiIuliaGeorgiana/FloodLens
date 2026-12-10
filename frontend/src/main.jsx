import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";

import AuthProvider from "./context/AuthProvider";
import App from "./App.jsx";
import "./styles/global.css";
import "./styles/fieldbook.css";


import {recoverChunk} from "./utils/chunkRecovery.mjs";
window.addEventListener("vite:preloadError", event => {
    if (recoverChunk(event.payload, sessionStorage, () => location.reload())) event.preventDefault();
});

createRoot(document.getElementById("root")).render(
    <StrictMode>
        <BrowserRouter>
            <AuthProvider>
                <App />
            </AuthProvider>
        </BrowserRouter>
    </StrictMode>
);