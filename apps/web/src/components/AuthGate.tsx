import { useState, type FormEvent } from 'react';
import {
  CITY_DEFAULT_COORDS,
  type Allergen,
  type AuthResponse,
  type City,
  type Diet,
} from '@twiggy/shared';
import { apiClient } from '../api/client';

const CITIES: City[] = ['Bengaluru', 'Mumbai', 'Delhi', 'Hyderabad', 'Chennai', 'Pune'];
const DIETS: Diet[] = ['veg', 'jain', 'egg', 'nonveg'];
const ALLERGENS: Allergen[] = [
  'dairy',
  'egg',
  'gluten',
  'peanut',
  'shellfish',
  'soy',
  'tree_nut',
];

interface AuthGateProps {
  onAuthenticated: (auth: AuthResponse) => void;
}

export function AuthGate({ onAuthenticated }: AuthGateProps) {
  const [mode, setMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [city, setCity] = useState<City>('Bengaluru');
  const [diet, setDiet] = useState<Diet>('veg');
  const [allergens, setAllergens] = useState<Allergen[]>([]);
  const [address, setAddress] = useState(CITY_DEFAULT_COORDS.Bengaluru.address);
  const [addressTyped, setAddressTyped] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  function chooseCity(next: City) {
    setCity(next);
    // An address in another city would be refused, so follow the city unless the user typed one.
    if (!addressTyped) setAddress(CITY_DEFAULT_COORDS[next].address);
  }

  function toggleAllergen(a: Allergen) {
    setAllergens((prev) => (prev.includes(a) ? prev.filter((x) => x !== a) : [...prev, a]));
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);
    try {
      const auth =
        mode === 'login'
          ? await apiClient.login(email, password)
          : await apiClient.register({
              email,
              password,
              name,
              diet,
              allergens,
              default_city: city,
              default_address: address,
            });
      onAuthenticated(auth);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  return (
    <div className="auth-container">
      <div className="auth-card">
        <h1>Twiggy Genie</h1>
        <p className="subtitle">AI-powered food ordering with strict dietary guardrails</p>

        <div className="tab-row">
          <button
            type="button"
            className={mode === 'login' ? 'tab active' : 'tab'}
            onClick={() => setMode('login')}
          >
            Sign In
          </button>
          <button
            type="button"
            className={mode === 'register' ? 'tab active' : 'tab'}
            onClick={() => setMode('register')}
          >
            Create Account
          </button>
        </div>

        <form onSubmit={handleSubmit} className="auth-form">
          {mode === 'register' && (
            <label>
              Name
              <input
                type="text"
                value={name}
                onChange={(e) => setName(e.target.value)}
                required
                placeholder="Aarav Sharma"
              />
            </label>
          )}

          <label>
            Email
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              required
              placeholder="you@example.com"
            />
          </label>

          <label>
            Password
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              minLength={6}
            />
          </label>

          {mode === 'register' && (
            <>
              <div className="form-row">
                <label>
                  City
                  <select value={city} onChange={(e) => chooseCity(e.target.value as City)}>
                    {CITIES.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </label>

                <label>
                  Diet
                  <select value={diet} onChange={(e) => setDiet(e.target.value as Diet)}>
                    {DIETS.map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <label>
                Delivery Address
                <input
                  type="text"
                  value={address}
                  onChange={(e) => {
                    setAddress(e.target.value);
                    setAddressTyped(e.target.value.trim() !== '');
                  }}
                  required
                />
              </label>

              <fieldset className="allergen-fieldset">
                <legend>Allergens to block</legend>
                <div className="chip-group">
                  {ALLERGENS.map((a) => (
                    <label key={a} className="chip-check">
                      <input
                        type="checkbox"
                        checked={allergens.includes(a)}
                        onChange={() => toggleAllergen(a)}
                      />
                      {a}
                    </label>
                  ))}
                </div>
              </fieldset>
            </>
          )}

          {error && <div className="error-banner">{error}</div>}

          <button type="submit" className="primary-btn" disabled={loading}>
            {loading ? 'Please wait...' : mode === 'login' ? 'Sign In' : 'Register'}
          </button>
        </form>
      </div>
    </div>
  );
}
