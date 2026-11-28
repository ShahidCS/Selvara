/* A1: a page that throws while drawing shows "This page didn't load" with Retry instead of a blank panel. The boundary resets when the route
   changes (`resetKey`), so one broken page never blanks the next one, without remounting a page that is working. */
import { Component, type ReactNode } from "react";
import { PageLoadError } from "@/components/ui";

export class PageBoundary extends Component<{ children: ReactNode; resetKey: string }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidUpdate(prev: { resetKey: string }) { if (prev.resetKey !== this.props.resetKey && this.state.failed) this.setState({ failed: false }); }
  componentDidCatch(err: unknown) {
    // the browser console only: no message text or stack is sent anywhere (it may hold record content)
    if (process.env.NODE_ENV !== "production") console.error(err);
  }
  render() {
    return this.state.failed ? <PageLoadError onRetry={() => this.setState({ failed: false })} /> : this.props.children;
  }
}
