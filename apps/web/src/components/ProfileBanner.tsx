import type { UserProfile } from '@twiggy/shared';
import type { AgentConstraintState } from '../api/client';

interface ProfileBannerProps {
  profile: UserProfile;
  constraints: AgentConstraintState | null;
  /** A message, a cart change or a reset is on its way; a new chat has to wait for the answer. */
  busy?: boolean;
  onResetChat: () => void;
  onLogout: () => void;
}

export function ProfileBanner({
  profile,
  constraints,
  busy = false,
  onResetChat,
  onLogout,
}: ProfileBannerProps) {
  const activeCity = constraints?.city ?? profile.default_city;
  const activeDiet = constraints?.diet ?? profile.diet;
  const activeAllergens = constraints?.allergens ?? profile.allergens;

  return (
    <header className="profile-banner">
      <div className="brand-block">
        <strong>Twiggy Genie</strong>
        <span className="user-name">{profile.name}</span>
      </div>

      <div className="constraint-badges" aria-label="Active constraints">
        <span className="badge city">{activeCity}</span>
        <span className="badge diet">Diet: {activeDiet}</span>
        {activeAllergens.length > 0 ? (
          <span className="badge allergen">No: {activeAllergens.join(', ')}</span>
        ) : (
          <span className="badge muted">No allergens</span>
        )}
        {constraints?.max_total !== null && constraints?.max_total !== undefined && (
          <span className="badge budget">Max ₹{constraints.max_total}</span>
        )}
        {constraints?.max_eta !== null && constraints?.max_eta !== undefined && (
          <span className="badge eta">≤ {constraints.max_eta} min</span>
        )}
      </div>

      <div className="banner-actions">
        <button type="button" className="secondary-btn" disabled={busy} onClick={onResetChat}>
          New Chat
        </button>
        <button type="button" className="secondary-btn" onClick={onLogout}>
          Sign Out
        </button>
      </div>
    </header>
  );
}
