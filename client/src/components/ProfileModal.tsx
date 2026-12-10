import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import { api, ApiError } from '../api/client';
import { useAuth } from '../context/AuthContext';
import { maybeOptimizeImage } from '../utils/imageOptimizer';
import { validateRealFullName } from '../utils/validation';
import { UserAvatar } from './UserAvatar';

interface ProfileModalProps {
  onClose: () => void;
}

export function ProfileModal({ onClose }: ProfileModalProps) {
  const { user, setUser, bumpAvatarVersion, logout } = useAuth();
  const [name, setName] = useState(user?.name ?? '');
  const [savingName, setSavingName] = useState(false);
  const [uploadingAvatar, setUploadingAvatar] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  if (!user) return null;

  async function handleNameSave(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setStatus(null);
    const nameCheck = validateRealFullName(name);
    if (!nameCheck.valid) {
      setError(nameCheck.error ?? 'Invalid display name');
      return;
    }
    setSavingName(true);
    try {
      const res = await api.updateProfile(nameCheck.clean);
      setUser(res.user);
      setName(res.user.name);
      setStatus('Profile name updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to update profile');
    } finally {
      setSavingName(false);
    }
  }

  async function handleAvatarSelect(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setStatus(null);
    setUploadingAvatar(true);
    try {
      const opt = await maybeOptimizeImage(file, true);
      const res = await api.uploadAvatar(opt.file);
      setUser(res.user);
      bumpAvatarVersion();
      setStatus('Profile photo updated.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to upload profile photo');
    } finally {
      setUploadingAvatar(false);
      e.target.value = '';
    }
  }

  async function handleRemoveAvatar() {
    setError(null);
    setStatus(null);
    setUploadingAvatar(true);
    try {
      const res = await api.removeAvatar();
      setUser(res.user);
      bumpAvatarVersion();
      setStatus('Profile photo removed.');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Unable to remove photo');
    } finally {
      setUploadingAvatar(false);
    }
  }

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="My Profile"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="modal-card profile-modal stack-md">
        <div className="modal-header">
          <div>
            <h2>Account Profile</h2>
            <p className="muted small">Manage your identity and vault profile photo</p>
          </div>
          <button type="button" className="btn btn-sm btn-ghost" onClick={onClose}>
            Close
          </button>
        </div>

        {error && <div className="alert alert-error">{error}</div>}
        {status && <div className="alert alert-success">{status}</div>}

        <div className="profile-hero-row">
          <UserAvatar
            userId={user.id}
            name={user.name}
            size="lg"
            preferImage={Boolean(user.hasAvatar)}
          />
          <div className="profile-identity">
            <div className="profile-name-line">
              <strong>{user.name}</strong>
              <span className={`badge badge-${user.role}`}>{user.role}</span>
            </div>
            <div className="muted small">{user.email}</div>
            <div className="muted small">
              Member since {new Date(user.createdAt).toLocaleDateString()}
            </div>
          </div>
        </div>

        <div className="profile-avatar-actions">
          <label className="btn btn-sm btn-secondary upload-btn-label">
            <span>{uploadingAvatar ? 'Uploading…' : 'Upload Profile Photo'}</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              disabled={uploadingAvatar}
              onChange={(e) => void handleAvatarSelect(e)}
              hidden
            />
          </label>
          {user.hasAvatar && (
            <button
              type="button"
              className="btn btn-sm btn-danger"
              disabled={uploadingAvatar}
              onClick={() => void handleRemoveAvatar()}
            >
              Remove Photo
            </button>
          )}
        </div>

        <form onSubmit={handleNameSave} className="profile-name-form">
          <label className="field">
            <span>Display Name</span>
            <input
              type="text"
              required
              minLength={2}
              maxLength={100}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <button type="submit" className="btn btn-primary" disabled={savingName}>
            {savingName ? 'Saving…' : 'Save Changes'}
          </button>
        </form>

        <div className="profile-footer-row">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            onClick={() => {
              onClose();
              void logout();
            }}
          >
            Sign out of VaultNexa
          </button>
        </div>
      </div>
    </div>
  );
}
