import { Dropdown } from 'twenty-ui/components/navigation';
import { IconBuildingSkyscraper, IconChevronDown } from 'twenty-ui/icon';
import { Button } from 'twenty-ui/primitives/input';

import { type OwnedCompany } from '../clients/client-companies';

type CorporateButtonProps = { name: string; companies: readonly OwnedCompany[]; onCompany: (companyId: string) => void };

// A member who owns a company, by the Owners tab's rule, gets one Corporate button; two or more
// companies make it a menu that names them.
export const CorporateButton = ({ name, companies, onCompany }: CorporateButtonProps) => {
  const [only] = companies;
  if (only === undefined) return null;
  if (companies.length === 1) {
    return (
      <Button variant="outline" data-card-action startIcon={<IconBuildingSkyscraper size={16} aria-hidden />} aria-label={`Corporate: ${only.name}`} onClick={() => onCompany(only.id)}>
        Corporate
      </Button>
    );
  }
  return (
    <Dropdown.Root type="menu">
      <Dropdown.Trigger
        render={
          <Button
            variant="outline"
            data-card-action
            startIcon={<IconBuildingSkyscraper size={16} aria-hidden />}
            endIcon={<IconChevronDown size={16} aria-hidden />}
            aria-label={`Corporate · ${companies.length}: companies of ${name}`}
          >
            {`Corporate · ${companies.length}`}
          </Button>
        }
      />
      <Dropdown.Content aria-label={`Companies of ${name}`}>
        {companies.map((company) => (
          <Dropdown.ActionItem key={company.id} onClick={() => onCompany(company.id)}>
            {company.name}
          </Dropdown.ActionItem>
        ))}
      </Dropdown.Content>
    </Dropdown.Root>
  );
};
