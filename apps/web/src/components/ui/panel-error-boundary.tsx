"use client";

import { Component, type ReactNode } from "react";

import { Notice } from "./notice";

export class PanelErrorBoundary extends Component<
  { children: ReactNode; errorMessage: string },
  { hasError: boolean }
> {
  state = { hasError: false };

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  render() {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <Notice className="leading-7" variant="dashed">
        {this.props.errorMessage}
      </Notice>
    );
  }
}
