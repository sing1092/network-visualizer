import { Component } from 'react'

export default class AppErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { error: null }
  }

  static getDerivedStateFromError(error) {
    return { error }
  }

  componentDidCatch(error, info) {
    console.error('Network Visualizer render error:', error, info)
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: '100svh',
            display: 'flex',
            flexDirection: 'column',
            alignItems: 'center',
            justifyContent: 'center',
            gap: '12px',
            padding: '24px',
            background: '#f4f5f8',
            color: '#0f172a',
            fontFamily: 'system-ui, Segoe UI, sans-serif',
            textAlign: 'center',
          }}
        >
          <h1 style={{ margin: 0, fontSize: '1.25rem' }}>화면을 불러오지 못했습니다</h1>
          <p style={{ margin: 0, maxWidth: '420px', fontSize: '0.9rem', opacity: 0.85 }}>
            일시적인 오류가 발생했습니다. 새로고침하면 대부분 복구됩니다. (캔버스 데이터는 브라우저에
            저장되어 있습니다.)
          </p>
          <button
            type="button"
            onClick={() => window.location.reload()}
            style={{
              marginTop: '8px',
              padding: '10px 18px',
              borderRadius: '10px',
              border: '1px solid #cbd5e1',
              background: '#fff',
              cursor: 'pointer',
              fontWeight: 600,
            }}
          >
            새로고침
          </button>
        </div>
      )
    }
    return this.props.children
  }
}
