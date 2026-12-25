import { createRoot } from "react-dom/client";
import { App } from "./features/sessions/App";
import "./style.css";

const root = document.getElementById("root");
if (root) createRoot(root).render(<App />);
