import React from 'react';

interface JerryLogoProps {
  size?: number;
  variant?: 'icon' | 'wordmark';
  className?: string;
}

export const JerryLogo: React.FC<JerryLogoProps> = ({
  size = 40,
  variant = 'icon',
  className = '',
}) => {
  if (variant === 'wordmark') {
    return (
      <img
        src="/logos/jerry-wordmark.png"
        alt="Jerry — Your AI Agent. Always here."
        style={{ height: size, width: 'auto' }}
        className={`object-contain select-none ${className}`}
        draggable={false}
      />
    );
  }

  return (
    <div
      style={{ width: size, height: size }}
      className={`rounded-2xl bg-[#FFFDF9] border border-[#E7DFD3] p-1 flex items-center justify-center shadow-2xs shrink-0 overflow-hidden ${className}`}
    >
      <img
        src="/logos/jerry-icon.png"
        alt="Jerry mascot logo"
        className="w-full h-full object-contain select-none"
        draggable={false}
      />
    </div>
  );
};
