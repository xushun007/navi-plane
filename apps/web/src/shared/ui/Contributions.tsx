import { Component, type ComponentType, type ReactNode } from "react";

// Static, trusted components only. Keep one broken contribution from replacing the host.
class ContributionBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return <small role="alert">此功能暂不可用</small>;
  }
}

export function Contributions<P extends object>({
  items,
  context,
}: {
  items: Readonly<Record<string, ComponentType<P>>>;
  context: NoInfer<P>;
}) {
  return Object.entries(items).map(([id, View]) => (
    <ContributionBoundary key={id}>
      <View {...context} />
    </ContributionBoundary>
  ));
}
