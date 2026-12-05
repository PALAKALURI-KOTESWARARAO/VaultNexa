import { useState } from 'react';
import { useAuth } from '../context/AuthContext';

interface UserAvatarProps {
  userId: string;
  name: string;
  size?: 'sm' | 'md' | 'lg';
  preferImage?: boolean;
}

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'U';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

export function UserAvatar({
  userId,
  name,
  size = 'sm',
  preferImage = true,
}: UserAvatarProps) {
  const { avatarVersion } = useAuth();
  const [imgFailed, setImgFailed] = useState(false);

  const src = `/api/auth/avatar/${encodeURIComponent(userId)}?v=${avatarVersion}`;

  return (
    <span className={`user-avatar avatar-${size}`} aria-hidden="true">
      {preferImage && !imgFailed ? (
        <img
          src={src}
          alt={name}
          className="avatar-img"
          onError={() => setImgFailed(true)}
        />
      ) : (
        <span className="avatar-initials">{getInitials(name)}</span>
      )}
    </span>
  );
}
