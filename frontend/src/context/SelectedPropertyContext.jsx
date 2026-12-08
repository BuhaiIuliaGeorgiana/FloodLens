import {createContext, useContext} from "react";

export const SelectedPropertyContext = createContext(null);

export function useSelectedProperty() {
    const context = useContext(SelectedPropertyContext);
    if (!context) {
        throw new Error("SelectedPropertyContext is not available.");
    }
    return context;
}
