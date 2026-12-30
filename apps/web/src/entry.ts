// Keep both interfaces independent, including their styles and startup requests.
if (/^\/dashboard\/?$/.test(location.pathname)) {
  document.title = "运维看板 · Navi Plane";
  void import("./features/ops/Dashboard");
} else {
  void import("./main");
}
