window.CaseGuard = window.CaseGuard || {};

(function (ns) {
  function showError(el, message) {
    if (!el) return;
    if (!message) {
      el.textContent = '';
      el.classList.add('hidden');
    } else {
      el.textContent = message;
      el.classList.remove('hidden');
    }
  }

  function initAuth({ onAuthenticated, onLoggedOut }) {
    const tabLogin = document.getElementById('tab-login');
    const tabRegister = document.getElementById('tab-register');
    const loginForm = document.getElementById('login-form');
    const registerForm = document.getElementById('register-form');
    const loginError = document.getElementById('login-error');
    const registerError = document.getElementById('register-error');
    const logoutBtn = document.getElementById('logout-btn');

    function switchTab(mode) {
      const isLogin = mode === 'login';
      tabLogin.classList.toggle('active', isLogin);
      tabRegister.classList.toggle('active', !isLogin);
      tabLogin.setAttribute('aria-selected', String(isLogin));
      tabRegister.setAttribute('aria-selected', String(!isLogin));
      loginForm.classList.toggle('hidden', !isLogin);
      registerForm.classList.toggle('hidden', isLogin);
      showError(loginError, '');
      showError(registerError, '');
    }

    tabLogin.addEventListener('click', () => switchTab('login'));
    tabRegister.addEventListener('click', () => switchTab('register'));

    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      showError(loginError, '');

      const email = document.getElementById('login-email').value.trim();
      const password = document.getElementById('login-password').value;

      try {
        const result = await ns.api.request('/api/auth/login', {
          method: 'POST',
          body: { email, password },
        });
        loginForm.reset();
        onAuthenticated(result.user, null);
      } catch (err) {
        showError(loginError, err.message);
      }
    });

    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      showError(registerError, '');

      const name = document.getElementById('reg-name').value.trim();
      const email = document.getElementById('reg-email').value.trim();
      const password = document.getElementById('reg-password').value;
      const deviceId = document.getElementById('reg-device-id').value.trim();
      const deviceName = document.getElementById('reg-device-name').value.trim();

      try {
        const result = await ns.api.request('/api/auth/register', {
          method: 'POST',
          body: { name, email, password, deviceId, deviceName },
        });
        registerForm.reset();
        onAuthenticated(result.user, result.device || null);
      } catch (err) {
        showError(registerError, err.message);
      }
    });

    logoutBtn.addEventListener('click', async () => {
      try {
        await ns.api.request('/api/auth/logout', { method: 'POST' });
      } catch (_) {
        // Proceed with local logout UI update even if network fails
      }
      onLoggedOut();
    });
  }

  ns.auth = { initAuth };
})(window.CaseGuard);
