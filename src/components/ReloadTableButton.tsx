import React, { useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';

export interface ReloadTableButtonProps {
  onReload: () => Promise<void> | void;
  loading?: boolean;
  disabled?: boolean;
  label?: string;
  loadingLabel?: string;
  size?: 'sm' | 'md';
  variant?: 'default' | 'light';
  title?: string;
  className?: string;
}

export const ReloadTableButton: React.FC<ReloadTableButtonProps> = ({
  onReload,
  loading = false,
  disabled = false,
  label = 'Recargar tabla',
  loadingLabel = 'Recargando...',
  size = 'sm',
  variant = 'default',
  title = 'Consultar datos actualizados desde el servidor',
  className = '',
}) => {
  const inFlightRef = useRef(false);
  const [internalLoading, setInternalLoading] = useState(false);

  const isBusy = Boolean(loading || internalLoading);
  const isDisabled = isBusy || disabled;

  const handleClick = async () => {
    if (isDisabled || inFlightRef.current) return;
    inFlightRef.current = true;
    setInternalLoading(true);
    try {
      await onReload();
    } catch {
      // El componente padre gestiona el mensaje de error sin vaciar la tabla.
    } finally {
      inFlightRef.current = false;
      setInternalLoading(false);
    }
  };

  const sizeClasses =
    size === 'md'
      ? 'px-3.5 py-2 text-sm gap-2 rounded-lg'
      : 'px-3 py-1.5 text-xs gap-1.5 rounded-lg';

  const variantClasses =
    variant === 'light'
      ? 'bg-white hover:bg-slate-50 active:bg-slate-100 text-slate-700 border border-slate-300 shadow-xs'
      : 'bg-white dark:bg-[#222222] hover:bg-slate-50 dark:hover:bg-[#2a2a2a] active:bg-slate-100 dark:active:bg-[#323232] text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-[#333333] shadow-xs';

  return (
    <button
      type="button"
      onClick={handleClick}
      disabled={isDisabled}
      aria-busy={isBusy}
      title={title}
      className={`inline-flex items-center justify-center font-semibold whitespace-nowrap transition-colors focus:outline-none focus:ring-2 focus:ring-blue-500/40 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer ${sizeClasses} ${variantClasses} ${className}`}
    >
      <RefreshCw
        className={`${size === 'md' ? 'w-4 h-4' : 'w-3.5 h-3.5'} shrink-0 ${
          isBusy ? 'animate-spin text-blue-600 dark:text-blue-400' : ''
        }`}
        aria-hidden="true"
      />
      <span>{isBusy ? loadingLabel : label}</span>
    </button>
  );
};

export default ReloadTableButton;
