/**
 * src/components/ui/Input.tsx
 * Form input primitives for SyncHub: Input, Textarea, Select, FormField.
 * All accept label, error, and className props for consistent styling.
 */

import React from 'react';
import { cn } from '@/lib/utils';

/* ── Shared base styles ────────────────────────────────────────────────── */

const inputBase =
  'block w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900 ' +
  'placeholder:text-gray-400 transition-colors ' +
  'focus:outline-none focus:ring-2 focus:ring-brand-500 focus:border-brand-500 ' +
  'disabled:cursor-not-allowed disabled:bg-gray-50 disabled:text-gray-500';

const errorBorder = 'border-red-400 focus:ring-red-400 focus:border-red-400';

/* ── FormField wrapper ─────────────────────────────────────────────────── */

interface FormFieldProps {
  label?: string;
  error?: string;
  hint?: string;
  required?: boolean;
  className?: string;
  children: React.ReactNode;
  id?: string;
}

export const FormField: React.FC<FormFieldProps> = ({
  label,
  error,
  hint,
  required,
  className,
  children,
  id,
}) => (
  <div className={cn('flex flex-col gap-1.5', className)}>
    {label && (
      <label
        htmlFor={id}
        className="text-sm font-medium text-gray-700 flex items-center gap-1"
      >
        {label}
        {required && <span className="text-red-500">*</span>}
      </label>
    )}
    {children}
    {hint && !error && (
      <p className="text-xs text-gray-500">{hint}</p>
    )}
    {error && (
      <p className="text-xs text-red-600 flex items-center gap-1">
        <span>⚠</span> {error}
      </p>
    )}
  </div>
);

/* ── Input ─────────────────────────────────────────────────────────────── */

interface InputProps extends React.InputHTMLAttributes<HTMLInputElement> {
  label?: string;
  error?: string;
  hint?: string;
  containerClassName?: string;
}

export const Input = React.forwardRef<HTMLInputElement, InputProps>(
  ({ label, error, hint, containerClassName, className, id, ...props }, ref) => {
    const fieldId = id ?? label?.toLowerCase().replace(/\s+/g, '-');
    return (
      <FormField
        label={label}
        error={error}
        hint={hint}
        id={fieldId}
        required={props.required}
        className={containerClassName}
      >
        <input
          ref={ref}
          id={fieldId}
          className={cn(inputBase, error && errorBorder, className)}
          {...props}
        />
      </FormField>
    );
  },
);

Input.displayName = 'Input';

/* ── Textarea ──────────────────────────────────────────────────────────── */

interface TextareaProps extends React.TextareaHTMLAttributes<HTMLTextAreaElement> {
  label?: string;
  error?: string;
  hint?: string;
  containerClassName?: string;
}

export const Textarea = React.forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ label, error, hint, containerClassName, className, id, ...props }, ref) => {
    const fieldId = id ?? label?.toLowerCase().replace(/\s+/g, '-');
    return (
      <FormField
        label={label}
        error={error}
        hint={hint}
        id={fieldId}
        required={props.required}
        className={containerClassName}
      >
        <textarea
          ref={ref}
          id={fieldId}
          rows={3}
          className={cn(inputBase, 'resize-y min-h-[80px]', error && errorBorder, className)}
          {...props}
        />
      </FormField>
    );
  },
);

Textarea.displayName = 'Textarea';

/* ── Select ────────────────────────────────────────────────────────────── */

interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

interface SelectProps extends React.SelectHTMLAttributes<HTMLSelectElement> {
  label?: string;
  error?: string;
  hint?: string;
  options: SelectOption[];
  placeholder?: string;
  containerClassName?: string;
}

export const Select = React.forwardRef<HTMLSelectElement, SelectProps>(
  (
    {
      label,
      error,
      hint,
      options,
      placeholder,
      containerClassName,
      className,
      id,
      ...props
    },
    ref,
  ) => {
    const fieldId = id ?? label?.toLowerCase().replace(/\s+/g, '-');
    return (
      <FormField
        label={label}
        error={error}
        hint={hint}
        id={fieldId}
        required={props.required}
        className={containerClassName}
      >
        <select
          ref={ref}
          id={fieldId}
          className={cn(
            inputBase,
            'cursor-pointer appearance-none',
            'bg-[url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 20 20\' fill=\'none\'%3E%3Cpath d=\'M7 7l3 3 3-3\' stroke=\'%236b7280\' stroke-width=\'1.5\' stroke-linecap=\'round\' stroke-linejoin=\'round\'/%3E%3C/svg%3E")] bg-[right_10px_center] bg-no-repeat bg-[length:16px] pr-8',
            error && errorBorder,
            className,
          )}
          {...props}
        >
          {placeholder && (
            <option value="" disabled>
              {placeholder}
            </option>
          )}
          {options.map((opt) => (
            <option key={opt.value} value={opt.value} disabled={opt.disabled}>
              {opt.label}
            </option>
          ))}
        </select>
      </FormField>
    );
  },
);

Select.displayName = 'Select';

/* ── PasswordInput (masked, with show/hide toggle) ─────────────────────── */

interface PasswordInputProps extends Omit<InputProps, 'type'> {}

export const PasswordInput = React.forwardRef<HTMLInputElement, PasswordInputProps>(
  (props, ref) => {
    const [show, setShow] = React.useState(false);
    return (
      <div className="relative">
        <Input ref={ref} {...props} type={show ? 'text' : 'password'} />
        <button
          type="button"
          onClick={() => setShow((s) => !s)}
          className="absolute right-3 top-[2.1rem] text-xs text-gray-500 hover:text-gray-700"
        >
          {show ? 'Hide' : 'Show'}
        </button>
      </div>
    );
  },
);

PasswordInput.displayName = 'PasswordInput';
