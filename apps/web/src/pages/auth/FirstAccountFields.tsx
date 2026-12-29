import { Trans } from "@lingui/react/macro";
import { MAX_PASSWORD_LENGTH } from "@rakazo/core";
import { Field, FieldGroup, FieldLabel, Input } from "@rakazo/ui-web";
import type { ReactNode } from "react";

export function FirstAccountFields({
  name,
  onNameChange,
  email,
  onEmailChange,
  onEmailBlur,
  emailHint,
  password,
  onPasswordChange,
}: {
  name: string;
  onNameChange: (name: string) => void;
  email: string;
  onEmailChange: (email: string) => void;
  onEmailBlur: () => void;
  emailHint: ReactNode;
  password: string;
  onPasswordChange: (password: string) => void;
}) {
  return (
    <FieldGroup>
      <Field>
        <FieldLabel htmlFor="setup-name">
          <Trans>Name</Trans>
        </FieldLabel>
        <Input
          id="setup-name"
          autoComplete="name"
          required
          maxLength={80}
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </Field>
      <Field>
        <FieldLabel htmlFor="setup-email">
          <Trans>Email</Trans>
        </FieldLabel>
        <Input
          id="setup-email"
          type="email"
          autoComplete="username"
          required
          value={email}
          onChange={(event) => onEmailChange(event.target.value)}
          onBlur={onEmailBlur}
        />
        {emailHint}
      </Field>
      <Field>
        <FieldLabel htmlFor="setup-password">
          <Trans>Password</Trans>
        </FieldLabel>
        <Input
          id="setup-password"
          type="password"
          autoComplete="new-password"
          required
          minLength={16}
          maxLength={MAX_PASSWORD_LENGTH}
          value={password}
          onChange={(event) => onPasswordChange(event.target.value)}
        />
      </Field>
    </FieldGroup>
  );
}
