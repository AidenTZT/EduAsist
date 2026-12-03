import React, { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
}

interface State {
  hasError: boolean;
  error: Error | null;
}

export class ErrorBoundary extends Component<Props, State> {
  public state: State = {
    hasError: false,
    error: null,
  };

  public static getDerivedStateFromError(error: Error): State {
    return { hasError: true, error };
  }

  public componentDidCatch(error: Error, errorInfo: ErrorInfo) {
    console.error('[EduAsist ErrorBoundary] Uncaught render error:', error, errorInfo);
  }

  private handleReload = () => {
    window.location.reload();
  };

  public render() {
    if (this.state.hasError) {
      return (
        <div className="min-h-screen bg-slate-50 dark:bg-[#000000] text-slate-900 dark:text-[#F4F4F5] flex items-center justify-center p-4 font-sans">
          <div className="max-w-md w-full bg-white dark:bg-[#121212] border border-slate-200 dark:border-[#27272A] rounded-3xl p-6 sm:p-8 text-center shadow-2xl">
            <div className="w-16 h-16 bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/20 text-rose-600 dark:text-rose-400 rounded-2xl flex items-center justify-center mx-auto mb-4">
              <AlertTriangle className="w-8 h-8" />
            </div>

            <h2 className="text-xl font-black text-slate-900 dark:text-white tracking-tight mb-2">
              Se detectó un inconveniente visual
            </h2>

            <p className="text-xs text-slate-600 dark:text-zinc-400 mb-4 leading-relaxed">
              La interfaz no pudo renderizarse correctamente. Esto puede deberse a restricciones temporales del navegador o una pérdida momentánea de conexión.
            </p>

            {this.state.error && (
              <details className="mb-6 text-left">
                <summary className="text-[11px] font-semibold text-slate-500 dark:text-zinc-400 cursor-pointer hover:text-slate-700 dark:hover:text-zinc-200">
                  Ver detalle técnico
                </summary>
                <div className="mt-2 bg-slate-50 dark:bg-[#181818] border border-slate-200 dark:border-[#27272A] rounded-xl p-3 overflow-auto max-h-32 text-[11px] font-mono text-rose-700 dark:text-rose-300">
                  {this.state.error.message || String(this.state.error)}
                </div>
              </details>
            )}

            <button
              type="button"
              onClick={this.handleReload}
              className="w-full py-3 px-4 min-h-[44px] rounded-xl font-bold text-xs uppercase tracking-wider bg-indigo-600 hover:bg-indigo-500 text-white flex items-center justify-center gap-2 transition-all cursor-pointer shadow-lg shadow-indigo-600/20"
            >
              <RefreshCw className="w-4 h-4" />
              Recargar Aplicación
            </button>
          </div>
        </div>
      );
    }

    return this.props.children;
  }
}
