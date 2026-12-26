import "./lib/zod-setup";
import "@shared/registrations";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import { watchTextSize } from "./hooks/use-large-text";

watchTextSize();
createRoot(document.getElementById("root")!).render(<App />);
