import { useState, type CSSProperties, type FormEvent } from 'react';
import { CoreApiClient } from 'twenty-client-sdk/core';
import { AppPath, navigate } from 'twenty-sdk/front-component';
import { IconPlus } from 'twenty-ui/icon';
import { Button, Input } from 'twenty-ui/primitives/input';
import { Text } from 'twenty-ui/primitives/typography';
import { themeCssVariables } from 'twenty-ui/theme';

// A client starts as a person. The name is all a new one needs; documents fill in the rest.
const createClient = async (firstName: string, lastName: string): Promise<string> => {
  const answer = (await new CoreApiClient().mutation({
    createPerson: { __args: { data: { name: { firstName, lastName } } }, id: true },
  } as never)) as { createPerson?: { id?: unknown } };
  const personId = answer.createPerson?.id;
  if (typeof personId !== 'string') throw new Error('person_not_created');
  return personId;
};

// Built on first render: the kit is a stub while Twenty's CLI reads the manifest.
const buildStyles = () => {
  const { spacing } = themeCssVariables;
  return {
    form: { display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: spacing[2], minWidth: 0 },
    field: { flex: '1 1 140px', minWidth: 0 },
  } satisfies Record<string, CSSProperties>;
};
let builtStyles: ReturnType<typeof buildStyles> | undefined;
const style = () => (builtStyles ??= buildStyles());

export const AddClient = () => {
  const [isOpen, setIsOpen] = useState(false);
  const [firstName, setFirstName] = useState('');
  const [lastName, setLastName] = useState('');
  const [isSaving, setIsSaving] = useState(false);
  const [problem, setProblem] = useState(false);

  const close = () => {
    setIsOpen(false);
    setFirstName('');
    setLastName('');
    setProblem(false);
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    if (firstName.trim() === '' && lastName.trim() === '') return;
    setIsSaving(true);
    setProblem(false);
    createClient(firstName.trim(), lastName.trim())
      .then((personId) => navigate(AppPath.RecordShowPage, { objectNameSingular: 'person', objectRecordId: personId }))
      .catch(() => setProblem(true))
      .finally(() => setIsSaving(false));
  };

  if (!isOpen) {
    return (
      <Button variant="solid" color="accent" startIcon={<IconPlus size={16} aria-hidden />} onClick={() => setIsOpen(true)}>
        Add new client
      </Button>
    );
  }

  return (
    <form onSubmit={save} style={style().form} aria-label="Add new client">
      <div style={style().field}>
        <Input aria-label="First name" placeholder="First name" autoFocus value={firstName} onChange={(event) => setFirstName(event.target.value)} />
      </div>
      <div style={style().field}>
        <Input aria-label="Last name" placeholder="Last name" value={lastName} onChange={(event) => setLastName(event.target.value)} />
      </div>
      <Button type="submit" variant="solid" color="accent" disabled={isSaving || (firstName.trim() === '' && lastName.trim() === '')}>
        {isSaving ? 'Adding…' : 'Add client'}
      </Button>
      <Button type="button" variant="ghost" onClick={close} disabled={isSaving}>
        Cancel
      </Button>
      {problem && (
        <Text role="alert" color="secondary">
          The client was not added. Nothing was changed. Try again.
        </Text>
      )}
    </form>
  );
};
