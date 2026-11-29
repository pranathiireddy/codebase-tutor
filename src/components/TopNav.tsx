import { useState } from 'react';
import { Menu, X } from 'lucide-react';
import { Link, useLocation } from 'react-router-dom';
import { useApp } from '../context/AppContext';

export function TopNav() {
  const location = useLocation();
  const { user, logout } = useApp();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const isActive = (path: string) => location.pathname === path;

  return (
    <header className="app-header sticky top-3 z-30 mx-auto mt-4 w-[calc(100%-2rem)] max-w-[1280px] rounded-2xl border border-[#232832] bg-[#0B0D10]/95 backdrop-blur-sm sm:w-[calc(100%-5rem)] md:rounded-full">
      <div className="mx-auto flex h-12 max-w-[1400px] items-center justify-between gap-6 px-5 sm:px-6">
        <Link
          to="/"
          aria-label="Plupus home"
          onClick={() => setMobileMenuOpen(false)}
          className="flex items-center gap-2 whitespace-nowrap shrink-0 hover:text-sky-400 transition-colors"
        >
          <img src="/brand/plupus-logo.png" alt="" className="brand-octopus h-7 w-7" />
          <span className="brand-wordmark text-xl leading-none">PLUPUS</span>
        </Link>

        <nav
          aria-label="Primary navigation"
          className={`${user ? 'hidden md:flex' : 'flex'} items-center gap-4 text-xs font-medium md:gap-6 md:text-sm`}
        >
          {user ? (
            <>
              <Link
                to="/"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  isActive('/') ? 'text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Explore
              </Link>
              <Link
                to="/workspace/dietrichgebert__ponytail"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  location.pathname.startsWith('/workspace') ? 'text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Ponytail Demo
              </Link>
              <Link
                to="/docs"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  isActive('/docs') && location.hash !== '#guide'
                    ? 'text-[#F3F4F6] font-semibold'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Documentation
              </Link>
              <Link
                to="/docs#guide"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  location.pathname === '/docs' && location.hash === '#guide'
                    ? 'text-[#F3F4F6] font-semibold'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Guide
              </Link>
              <Link
                to="/settings"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  isActive('/settings') ? 'text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Settings
              </Link>
              <button
                type="button"
                onClick={() => void logout()}
                className="whitespace-nowrap shrink-0 cursor-pointer text-[#9CA3AF] transition-colors hover:text-[#F3F4F6]"
              >
                Sign out ({user.name.split(' ')[0]})
              </button>
            </>
          ) : (
            <>
              <Link
                to="/docs"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  isActive('/docs') && location.hash !== '#guide'
                    ? 'text-[#F3F4F6] font-semibold'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Documentation
              </Link>
              <Link
                to="/docs#guide"
                className={`whitespace-nowrap shrink-0 transition-colors ${
                  location.pathname === '/docs' && location.hash === '#guide'
                    ? 'text-[#F3F4F6] font-semibold'
                    : 'text-[#9CA3AF] hover:text-[#F3F4F6]'
                }`}
              >
                Guide
              </Link>
            </>
          )}
        </nav>

        {user && (
          <div className="flex shrink-0 items-center gap-2">
            <Link
              to="/workspace/dietrichgebert__ponytail"
              onClick={() => setMobileMenuOpen(false)}
              className="shrink-0 whitespace-nowrap rounded-lg bg-sky-500 px-3.5 py-1.5 text-xs font-semibold text-[#0B0D10] transition-colors hover:bg-sky-400"
            >
              Open Workspace
            </Link>
            <button
              type="button"
              onClick={() => setMobileMenuOpen((open) => !open)}
              aria-expanded={mobileMenuOpen}
              aria-label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
              className="rounded-lg p-1.5 text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-[#F3F4F6] md:hidden cursor-pointer"
            >
              {mobileMenuOpen ? <X className="h-4 w-4" /> : <Menu className="h-4 w-4" />}
            </button>
          </div>
        )}
      </div>

      {user && mobileMenuOpen && (
        <nav
          aria-label="Mobile navigation"
          className="flex flex-col gap-1 border-t border-[#232832] px-4 py-3 text-xs font-medium md:hidden"
        >
          <Link
            to="/"
            onClick={() => setMobileMenuOpen(false)}
            className={`rounded-md px-2.5 py-2 ${isActive('/') ? 'bg-sky-500/15 text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF]'}`}
          >
            Explore
          </Link>
          <Link
            to="/workspace/dietrichgebert__ponytail"
            onClick={() => setMobileMenuOpen(false)}
            className={`rounded-md px-2.5 py-2 ${location.pathname.startsWith('/workspace') ? 'bg-sky-500/15 text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF]'}`}
          >
            Ponytail Demo
          </Link>
          <Link
            to="/docs"
            onClick={() => setMobileMenuOpen(false)}
            className={`rounded-md px-2.5 py-2 ${isActive('/docs') ? 'bg-sky-500/15 text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF]'}`}
          >
            Documentation & Guide
          </Link>
          <Link
            to="/settings"
            onClick={() => setMobileMenuOpen(false)}
            className={`rounded-md px-2.5 py-2 ${isActive('/settings') ? 'bg-sky-500/15 text-[#F3F4F6] font-semibold' : 'text-[#9CA3AF]'}`}
          >
            Settings
          </Link>
          <button
            type="button"
            onClick={() => {
              setMobileMenuOpen(false);
              void logout();
            }}
            className="rounded-md px-2.5 py-2 text-left text-[#9CA3AF] hover:bg-[#1A1F28] hover:text-[#F3F4F6] cursor-pointer"
          >
            Sign out ({user.name.split(' ')[0]})
          </button>
        </nav>
      )}
    </header>
  );
}
