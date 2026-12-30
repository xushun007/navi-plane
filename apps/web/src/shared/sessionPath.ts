import { session } from "@navi/protocol/public";

export function sessionPath(id: string) {
  return id ? `/c/${id}` : "/";
}

export function activeSession() {
  const id = /^\/c\/([^/]+)$/.exec(location.pathname)?.[1];
  return session.shape.id.safeParse(id).data ?? "";
}
