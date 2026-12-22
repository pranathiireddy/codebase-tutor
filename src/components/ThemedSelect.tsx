import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check, ChevronDown } from 'lucide-react';

export interface ThemedSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface ThemedSelectProps {
  id?: string;
  value: string;
  options: ThemedSelectOption[];
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  className?: string;
  buttonClassName?: string;
  menuAlign?: 'left' | 'right';
}

export function ThemedSelect({
  id,
  value,
  options,
  onChange,
  placeholder = 'Select...',
  disabled = false,
  ariaLabel,
  className = '',
  buttonClassName = 'px-3 py-1.5 text-xs',
  menuAlign = 'left',
}: ThemedSelectProps) {
  const [open, setOpen] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState<number>(-1);
  const [menuStyle, setMenuStyle] = useState<React.CSSProperties>({});
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const listboxId = useId();

  const selectedOption = options.find((opt) => opt.value === value);

  useLayoutEffect(() => {
    if (!open || !triggerRef.current) return;
    const updatePosition = () => {
      const rect = triggerRef.current?.getBoundingClientRect();
      if (!rect) return;
      if (menuAlign === 'right') {
        setMenuStyle({
          position: 'fixed',
          top: rect.bottom + 4,
          right: Math.max(8, window.innerWidth - rect.right),
          minWidth: rect.width,
        });
      } else {
        setMenuStyle({
          position: 'fixed',
          top: rect.bottom + 4,
          left: Math.max(8, rect.left),
          minWidth: rect.width,
        });
      }
    };
    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, menuAlign]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node;
      if (
        containerRef.current &&
        !containerRef.current.contains(target) &&
        (!menuRef.current || !menuRef.current.contains(target))
      ) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    window.addEventListener('mousedown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  const moveHighlight = (step: 1 | -1) => {
    if (options.length === 0) return;
    let next = highlightedIndex;
    for (let i = 0; i < options.length; i += 1) {
      next = (next + step + options.length) % options.length;
      if (!options[next]?.disabled) {
        setHighlightedIndex(next);
        return;
      }
    }
  };

  const handleToggle = () => {
    if (disabled || options.length === 0) return;
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        const selectedIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
        setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : options.findIndex((opt) => !opt.disabled));
      }
      return next;
    });
  };

  const handleSelect = (option: ThemedSelectOption) => {
    if (option.disabled) return;
    onChange(option.value);
    setOpen(false);
    triggerRef.current?.focus();
  };

  const handleTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || options.length === 0) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!open) {
        setOpen(true);
        const selectedIdx = options.findIndex((opt) => opt.value === value && !opt.disabled);
        setHighlightedIndex(selectedIdx >= 0 ? selectedIdx : options.findIndex((opt) => !opt.disabled));
      } else {
        moveHighlight(event.key === 'ArrowDown' ? 1 : -1);
      }
    } else if (event.key === 'Enter' || event.key === ' ') {
      if (open && highlightedIndex >= 0 && options[highlightedIndex]) {
        event.preventDefault();
        handleSelect(options[highlightedIndex]);
      }
    } else if (event.key === 'Tab' && open) {
      setOpen(false);
    }
  };

  return (
    <div ref={containerRef} className={`relative ${className}`}>
      <button
        ref={triggerRef}
        id={id}
        type="button"
        disabled={disabled}
        aria-label={ariaLabel}
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        onClick={handleToggle}
        onKeyDown={handleTriggerKeyDown}
        className={`flex w-full items-center justify-between gap-2 rounded-md border border-[#9ec6dc] bg-gradient-to-br from-[#dff1fa]/90 to-[#c3e2f2]/85 backdrop-blur-xl text-left text-[#132834] shadow-[inset_0_1px_0_rgba(255,255,255,0.88),0_2px_10px_rgba(42,88,112,0.1)] transition-colors hover:border-[#7fb8d4] focus:border-[#5aa4c8] focus:outline-none dark:border-white/15 dark:from-[#161619]/95 dark:to-[#111114]/95 dark:text-white dark:shadow-none dark:hover:border-white/30 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer ${buttonClassName}`}
      >
        <span className={`truncate ${selectedOption ? 'text-[#132834] dark:text-white' : 'text-[#4c6978] dark:text-zinc-400'}`}>
          {selectedOption?.label ?? placeholder}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#226e91] dark:text-zinc-300 transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={menuRef}
            id={listboxId}
            role="listbox"
            aria-label={ariaLabel}
            style={menuStyle}
            className="z-[9999] w-max max-w-[300px] max-h-60 overflow-y-auto rounded-lg border border-[#9ec6dc] bg-gradient-to-br from-[#eaf6fc]/96 to-[#cce6f4]/95 backdrop-blur-2xl p-1 shadow-[0_14px_34px_rgba(42,88,112,0.22),inset_0_1px_0_rgba(255,255,255,0.92)] dark:border-white/15 dark:from-[#141417]/98 dark:to-[#0c0c0f]/98 dark:shadow-none space-y-0.5"
          >
            {options.map((option, idx) => {
              const isSelected = option.value === value;
              const isHighlighted = idx === highlightedIndex;
              return (
                <button
                  key={option.value}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={option.disabled}
                  onMouseEnter={() => setHighlightedIndex(idx)}
                  onClick={() => handleSelect(option)}
                  className={`flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left text-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                    isSelected
                      ? 'bg-[#b7dcf0] font-semibold text-[#132834] dark:bg-white dark:text-black'
                      : isHighlighted
                        ? 'bg-[#cde7f5] text-[#132834] dark:bg-white/12 dark:text-white'
                        : 'text-[#132834] hover:bg-[#cde7f5] dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white'
                  }`}
                >
                  <span className="truncate">{option.label}</span>
                  {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[#1d6688] dark:text-black" />}
                </button>
              );
            })}
          </div>,
          document.body
        )}
    </div>
  );
}
