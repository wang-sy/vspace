import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { api } from '../components/shared';

export function Login() {
  const [username, setUsername] = useState('');
  const nav = useNavigate();
  const [error, setError] = useState('');
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand-mark">V</div>
        <h1>欢迎来到 VSpace</h1>
        <p>让团队的工作和决策，都有清晰的上下文。</p>
        <a className="button wide" href="/auth/feishu">
          使用飞书账号登录
        </a>
        <div className="divider">开发环境</div>
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            try {
              await api('/auth/dev-login', 'POST', { username });
              nav('/');
              window.location.reload();
            } catch (err) {
              setError((err as Error).message);
            }
          }}
        >
          <input
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            placeholder="开发登录名称"
            required
          />
          <button className="secondary wide">开发登录</button>
        </form>
        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}
