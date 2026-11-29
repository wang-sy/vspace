import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';

import { api } from '../components/shared';

export function Login() {
  const [username, setUsername] = useState('');
  const nav = useNavigate();
  const [error, setError] = useState('');
  const [devUsers, setDevUsers] = useState<{ id: string; name: string }[] | null>(null);
  useEffect(() => {
    fetch('/auth/dev-users')
      .then((response) => (response.ok ? response.json() : null))
      .then(setDevUsers)
      .catch(() => setDevUsers(null));
  }, []);
  async function login(name: string) {
    try {
      await api('/auth/dev-login', 'POST', { username: name });
      nav('/');
      window.location.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  }
  return (
    <div className="login">
      <div className="login-card">
        <div className="brand-mark">V</div>
        <h1>欢迎来到 VSpace</h1>
        <p>让团队的工作和决策，都有清晰的上下文。</p>
        <a className="button wide" href="/auth/feishu">
          使用飞书账号登录
        </a>
        {devUsers && (
          <>
            <div className="divider">开发环境</div>
            <div className="inline">
              {devUsers.map((user) => (
                <button className="secondary" key={user.id} onClick={() => login(user.name)}>
                  {user.name}
                </button>
              ))}
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void login(username);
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
          </>
        )}
        {error && <div className="error">{error}</div>}
      </div>
    </div>
  );
}
