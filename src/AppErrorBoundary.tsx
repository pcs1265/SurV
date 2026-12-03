import { Component, type ReactNode } from 'react';
import { describeError, ErrorScreen } from './ErrorScreen';

export class AppErrorBoundary extends Component<{ children: ReactNode }, { detail?: string }> {
  state: { detail?: string } = {};

  static getDerivedStateFromError(error: unknown) {
    return { detail: describeError(error) };
  }

  componentDidMount() {
    window.addEventListener('error', this.handleError);
    window.addEventListener('unhandledrejection', this.handleRejection);
  }

  componentWillUnmount() {
    window.removeEventListener('error', this.handleError);
    window.removeEventListener('unhandledrejection', this.handleRejection);
  }

  private showError(detail: string) {
    this.setState(current => current.detail === undefined ? { detail } : null);
  }

  private handleError = (event: ErrorEvent) => {
    this.showError(describeError(event.error ?? event.message));
  };

  private handleRejection = (event: PromiseRejectionEvent) => {
    this.showError(describeError(event.reason));
  };

  render() {
    if (this.state.detail === undefined) return this.props.children;
    return (
      <ErrorScreen title="성간 항로에 오류가 발생했습니다"
        message="다시 시도하면 현재 페이지를 새로 불러옵니다."
        detail={this.state.detail} onRetry={() => window.location.reload()} />
    );
  }
}
