import React from 'react';

export default class ErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = {error: null};
  }

  static getDerivedStateFromError(error) {
    return {error};
  }

  componentDidCatch(error, info) {
    console.error('ErrorBoundary caught error:', error, info?.componentStack || '');
  }

  componentDidUpdate(prevProps) {
    if (this.state.error && prevProps.resetKey !== this.props.resetKey) {
      this.setState({error: null});
    }
  }

  reset = () => {
    this.setState({error: null});
    this.props.onReset?.();
  };

  render() {
    if (!this.state.error) return this.props.children;
    const message = String(this.state.error?.message || this.state.error || '发生未知渲染错误').slice(0, 400);
    return (
      <div className="error-boundary" role="alert" data-testid="error-boundary">
        <div className="error-boundary-card">
          <h3>{this.props.title || '界面出现异常'}</h3>
          <p className="error-boundary-message">{message}</p>
          <div className="error-boundary-actions">
            <button type="button" className="primary small-button" data-testid="error-boundary-retry" onClick={this.reset}>
              重试
            </button>
            {this.props.onHome && (
              <button
                type="button"
                className="subtle small-button"
                data-testid="error-boundary-home"
                onClick={() => {
                  this.setState({error: null});
                  this.props.onHome();
                }}
              >
                返回首页
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }
}
