import React, { useEffect, useId, useRef, useState } from 'react';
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
  const containerRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const listboxId = useId();

  const selectedOption = options.find((opt) => opt.value === value);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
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
        className={`flex w-full items-center justify-between gap-2 rounded-md border border-[#c4dce8] bg-gradient-to-br from-[#edf7fb] to-[#dcecf4] text-left text-[#172d3a] shadow-[inset_0_1px_2px_rgba(79,125,146,0.07),0_1px_0_rgba(255,255,255,0.9)] transition-colors hover:border-[#8fc7df] focus:border-[#64acd0] focus:outline-none disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer ${buttonClassName}`}
      >
        <span className={`truncate ${selectedOption ? 'text-[#172d3a]' : 'text-[#526d7c]'}`}>
          {selectedOption?.label ?? placeholder}
        </span>
        <ChevronDown
          className={`h-3.5 w-3.5 shrink-0 text-[#28789c] transition-transform ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {open && (
        <div
          id={listboxId}
          role="listbox"
          aria-label={ariaLabel}
          className={`absolute ${menuAlign === 'right' ? 'right-0' : 'left-0'} top-full z-50 mt-1 min-w-full w-max max-w-[300px] max-h-60 overflow-y-auto rounded-lg border border-[#c4dce8] bg-gradient-to-br from-[#f8fcfe] to-[#e4f1f7] p-1 shadow-[0_12px_28px_rgba(49,91,112,0.16)] space-y-0.5`}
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
                    ? 'bg-[#cce6f4] font-semibold text-[#172d3a]'
                    : isHighlighted
                      ? 'bg-[#dceef7] text-[#172d3a]'
                      : 'text-[#172d3a] hover:bg-[#dceef7]'
                }`}
              >
                <span className="truncate">{option.label}</span>
                {isSelected && <Check className="h-3.5 w-3.5 shrink-0 text-[#28789c]" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
