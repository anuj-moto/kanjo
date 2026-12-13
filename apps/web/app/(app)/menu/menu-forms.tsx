'use client';
import { useEffect, useState, type ReactNode } from 'react';
import { Camera, ImageOff, Pencil, Plus, Save } from 'lucide-react';
import { plainRupees } from '@kanjo/core';
import { cn } from 'cn';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { MoneyInput } from '@/components/kanjo/money-input';
import { Notice } from '@/components/kanjo/notice';
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from '@/components/kanjo/responsive-dialog';
import { useAct } from '@/components/kanjo/menu/use-act';
import type { CategoryRow, DishRow, StationRow } from '@/server/menu';
import { shrinkPhoto } from '../receive/_flow/photo';
import {
  saveCategoryAction,
  saveDishAction,
  saveGuestPageAction,
  saveStationAction,
  setAvailableAction,
} from './actions';

const pill =
  'h-11 flex-1 rounded-2xl bg-card data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground';
const fieldLabel = 'font-semibold';
const LOGO_AS_IS_BYTES = 1_500_000; // under the server's 6 MB request limit with room to spare

function Sheet({
  open,
  onOpenChange,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  title: string;
  description: string;
  children: ReactNode;
  footer: ReactNode;
}) {
  return (
    <ResponsiveDialog open={open} onOpenChange={onOpenChange} repositionInputs={false}>
      <ResponsiveDialogContent className="data-[vaul-drawer-direction=bottom]:max-h-[92dvh]">
        <div className="mx-auto w-full max-w-lg overflow-y-auto">
          <ResponsiveDialogHeader>
            <ResponsiveDialogTitle>{title}</ResponsiveDialogTitle>
            <ResponsiveDialogDescription>{description}</ResponsiveDialogDescription>
          </ResponsiveDialogHeader>
          <div className="space-y-4 px-5">{children}</div>
          <ResponsiveDialogFooter>{footer}</ResponsiveDialogFooter>
        </div>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}

/** A switch on a card-like row, its words on the left: the whole row is the label. */
function SwitchRow({
  id,
  label,
  note,
  checked,
  onChange,
  disabled,
}: {
  id: string;
  label: string;
  note?: string;
  checked: boolean;
  onChange: (on: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <label
      htmlFor={id}
      className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-2xl bg-card px-4 py-3"
    >
      <span className="min-w-0">
        <span className="block font-medium">{label}</span>
        {note ? <span className="mt-0.5 block text-sm text-muted-foreground">{note}</span> : null}
      </span>
      <Switch id={id} checked={checked} onCheckedChange={onChange} disabled={disabled} />
    </label>
  );
}

/** A photo to keep, replace or remove: what's stored now (or the new one picked), and the buttons to change it. */
function PhotoField({
  id,
  label,
  hint,
  current,
  file,
  onFile,
  removed,
  onRemoved,
}: {
  id: string;
  label: string;
  hint: string;
  current: string | null;
  file: File | null;
  onFile: (f: File | null) => void;
  removed: boolean;
  onRemoved: (r: boolean) => void;
}) {
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (!file) {
      setPreview(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);
  const shown = preview ?? (removed ? null : current);
  return (
    <div>
      <span className={cn('block', fieldLabel)}>{label}</span>
      <div className="mt-2 flex items-center gap-3">
        <span className="grid size-20 shrink-0 place-items-center overflow-hidden rounded-xl border bg-muted">
          {shown ? (
            // eslint-disable-next-line @next/next/no-img-element -- a public storage address or a local preview
            <img src={shown} alt={`${label}, as guests will see it`} className="size-full object-cover" />
          ) : (
            <ImageOff aria-hidden className="size-5 text-muted-foreground" />
          )}
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <label
            htmlFor={id}
            className="inline-flex h-11 cursor-pointer items-center justify-center gap-2 rounded-2xl bg-card px-4 text-sm font-semibold transition-colors focus-within:ring-[3px] focus-within:ring-ring/40 hover:bg-accent"
          >
            <Camera aria-hidden className="size-4" />
            {shown ? 'Change photo' : 'Add a photo'}
            <input
              id={id}
              type="file"
              accept="image/jpeg,image/png,image/webp,image/heic"
              className="sr-only"
              onChange={(e) => {
                onFile(e.target.files?.[0] ?? null);
                onRemoved(false);
                e.target.value = '';
              }}
            />
          </label>
          {shown ? (
            <Button
              type="button"
              variant="ghost"
              className="text-destructive"
              onClick={() => {
                onFile(null);
                onRemoved(true);
              }}
            >
              Remove photo
            </Button>
          ) : null}
        </div>
      </div>
      <p className="mt-1.5 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

// ---------------------------------------------------------------- stations

export function StationButton({ station }: { station?: StationRow }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(station?.name ?? '');
  const [kind, setKind] = useState<string>(station?.kind ?? 'kitchen');
  const [active, setActive] = useState(station?.active ?? true);
  const { busy, problem, setProblem, run } = useAct();
  const reset = () => {
    setName(station?.name ?? '');
    setKind(station?.kind ?? 'kitchen');
    setActive(station?.active ?? true);
    setProblem(null);
    setOpen(true);
  };
  return (
    <>
      {station ? (
        <Button size="icon-sm" variant="ghost" aria-label={`Edit ${station.name}`} onClick={reset}>
          <Pencil aria-hidden />
        </Button>
      ) : (
        <Button variant="outline" className="w-full" onClick={reset}>
          <Plus aria-hidden />
          Add a station
        </Button>
      )}
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={station ? station.name : 'Add a station'}
        description="Where dishes are prepared. Each station has its own screen: the kitchen sees only kitchen tickets, the bar only bar tickets."
        footer={
          <Button
            size="lg"
            disabled={busy || !name.trim()}
            onClick={() =>
              run(
                () => saveStationAction({ id: station?.id ?? null, name, kind, active }),
                station ? 'Station saved' : `${name.trim()} added`,
                () => setOpen(false),
              )
            }
          >
            {busy ? <Spinner aria-hidden /> : null}
            {station ? 'Save' : 'Add station'}
          </Button>
        }
      >
        <div>
          <Label htmlFor="st-name" className={fieldLabel}>
            Name
          </Label>
          <Input
            id="st-name"
            className="mt-2"
            maxLength={40}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Tandoor"
          />
        </div>
        <fieldset>
          <legend className={cn('mb-2', fieldLabel)}>Kind</legend>
          <ToggleGroup
            type="single"
            spacing={2}
            value={kind}
            onValueChange={(k) => {
              if (k) setKind(k);
            }}
            className="flex w-full"
          >
            <ToggleGroupItem value="kitchen" className={pill}>
              Kitchen
            </ToggleGroupItem>
            <ToggleGroupItem value="bar" className={pill}>
              Bar
            </ToggleGroupItem>
          </ToggleGroup>
        </fieldset>
        {station ? (
          <SwitchRow
            id="st-active"
            label="In use"
            note="Switched off, it takes no dishes. Move its dishes to another station first."
            checked={active}
            onChange={setActive}
          />
        ) : null}
        {problem ? <Notice tone="stop">{problem}</Notice> : null}
      </Sheet>
    </>
  );
}

// ---------------------------------------------------------------- categories

export function CategoryButton({ category }: { category?: CategoryRow }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState(category?.name ?? '');
  const [active, setActive] = useState(category?.active ?? true);
  const { busy, problem, setProblem, run } = useAct();
  const reset = () => {
    setName(category?.name ?? '');
    setActive(category?.active ?? true);
    setProblem(null);
    setOpen(true);
  };
  return (
    <>
      {category ? (
        <Button size="icon-sm" variant="ghost" aria-label={`Edit the category ${category.name}`} onClick={reset}>
          <Pencil aria-hidden />
        </Button>
      ) : (
        <Button variant="outline" className="w-full" onClick={reset}>
          <Plus aria-hidden />
          Add a category
        </Button>
      )}
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={category ? category.name : 'Add a category'}
        description="A heading on the menu, like Starters or Drinks. Guests see the categories in this order."
        footer={
          <Button
            size="lg"
            disabled={busy || !name.trim()}
            onClick={() =>
              run(
                () => saveCategoryAction({ id: category?.id ?? null, name, active }),
                category ? 'Category saved' : `${name.trim()} added`,
                () => setOpen(false),
              )
            }
          >
            {busy ? <Spinner aria-hidden /> : null}
            {category ? 'Save' : 'Add category'}
          </Button>
        }
      >
        <div>
          <Label htmlFor="cat-name" className={fieldLabel}>
            Name
          </Label>
          <Input
            id="cat-name"
            className="mt-2"
            maxLength={60}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Starters"
          />
        </div>
        <SwitchRow
          id="cat-active"
          label="Shown to guests"
          note="Hidden, none of its dishes show on the guest menu."
          checked={active}
          onChange={setActive}
        />
        {problem ? <Notice tone="stop">{problem}</Notice> : null}
      </Sheet>
    </>
  );
}

// ---------------------------------------------------------------- dishes

interface DishForm {
  name: string;
  categoryId: string;
  description: string;
  price: string;
  prepMinutes: string;
  stationId: string;
  diet: string;
  active: boolean;
}

export function DishButton({
  dish,
  photoUrl,
  categoryId,
  categories,
  stations,
}: {
  dish?: DishRow;
  photoUrl?: string | null;
  categoryId: string;
  categories: CategoryRow[];
  stations: StationRow[];
}) {
  const live = stations.filter((s) => s.active || s.id === dish?.station_id);
  const firstStation = stations.find((s) => s.active)?.id ?? '';
  const initial = (): DishForm =>
    dish
      ? {
          name: dish.name,
          categoryId: dish.category_id,
          description: dish.description ?? '',
          price: plainRupees(dish.price_kobo),
          prepMinutes: String(dish.prep_minutes),
          stationId: dish.station_id ?? firstStation,
          diet: dish.diet ?? '',
          active: dish.active,
        }
      : {
          name: '',
          categoryId,
          description: '',
          price: '',
          prepMinutes: '10',
          stationId: firstStation,
          diet: '',
          active: true,
        };
  const [open, setOpen] = useState(false);
  const [f, setF] = useState<DishForm>(initial);
  const [photo, setPhoto] = useState<File | null>(null);
  const [removed, setRemoved] = useState(false);
  const { busy, problem, setProblem, run } = useAct();
  const prep = Number(f.prepMinutes);
  const prepares = f.prepMinutes.trim() !== '' && Number.isFinite(prep) && prep > 0;
  const reset = () => {
    setF(initial());
    setPhoto(null);
    setRemoved(false);
    setProblem(null);
    setOpen(true);
  };
  const save = () =>
    run(
      async () => {
        const fd = new FormData();
        fd.set('id', dish?.id ?? '');
        for (const [k, val] of Object.entries(f)) fd.set(k, k === 'active' ? (val ? 'yes' : 'no') : String(val));
        if (photo) fd.set('photo', await shrinkPhoto(photo));
        if (removed && !photo) fd.set('removePhoto', 'yes');
        return saveDishAction(fd);
      },
      dish ? 'Dish saved' : `${f.name.trim()} added`,
      () => setOpen(false),
    );
  return (
    <>
      {dish ? (
        <Button size="icon-sm" variant="ghost" aria-label={`Edit ${dish.name}`} onClick={reset}>
          <Pencil aria-hidden />
        </Button>
      ) : (
        <Button variant="outline" className="w-full" onClick={reset}>
          <Plus aria-hidden />
          Add a dish
        </Button>
      )}
      <Sheet
        open={open}
        onOpenChange={setOpen}
        title={dish ? dish.name : 'Add a dish'}
        description="The name, price and preparation time are copied onto each order as it is placed, so a change applies to new orders only."
        footer={
          <Button
            size="lg"
            disabled={busy || !f.name.trim() || !f.price.trim() || !f.categoryId || (prepares && !f.stationId)}
            onClick={save}
          >
            {busy ? <Spinner aria-hidden /> : null}
            {dish ? 'Save' : 'Add dish'}
          </Button>
        }
      >
        <div>
          <Label htmlFor="dish-name" className={fieldLabel}>
            Name
          </Label>
          <Input
            id="dish-name"
            className="mt-2"
            maxLength={80}
            value={f.name}
            onChange={(e) => setF({ ...f, name: e.target.value })}
            placeholder="Paneer Tikka"
          />
        </div>
        <div>
          <Label htmlFor="dish-category" className={fieldLabel}>
            Category
          </Label>
          <Select value={f.categoryId} onValueChange={(c) => setF({ ...f, categoryId: c })}>
            <SelectTrigger id="dish-category" className="mt-2 w-full">
              <SelectValue placeholder="Pick one" />
            </SelectTrigger>
            <SelectContent>
              {categories.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <div>
          <Label htmlFor="dish-price" className={fieldLabel}>
            Price
          </Label>
          <MoneyInput
            id="dish-price"
            className="mt-2"
            value={f.price}
            onChange={(e) => setF({ ...f, price: e.target.value })}
            placeholder="320"
          />
          <p className="mt-1.5 text-xs text-muted-foreground">Before GST. The bill adds the service charge and GST.</p>
        </div>
        <div>
          <Label htmlFor="dish-desc" className={fieldLabel}>
            Description (optional)
          </Label>
          <Textarea
            id="dish-desc"
            rows={2}
            maxLength={300}
            className="mt-2"
            value={f.description}
            onChange={(e) => setF({ ...f, description: e.target.value })}
            placeholder="Cottage cheese marinated in spiced yoghurt, charred in the tandoor"
          />
        </div>
        <fieldset>
          <legend className={cn('mb-2', fieldLabel)}>Veg or non-veg (optional)</legend>
          <ToggleGroup
            type="single"
            spacing={2}
            value={f.diet}
            onValueChange={(d) => setF({ ...f, diet: d })}
            className="flex w-full"
          >
            <ToggleGroupItem value="veg" className={pill}>
              Veg
            </ToggleGroupItem>
            <ToggleGroupItem value="non_veg" className={pill}>
              Non-veg
            </ToggleGroupItem>
            <ToggleGroupItem value="egg" className={pill}>
              Egg
            </ToggleGroupItem>
          </ToggleGroup>
        </fieldset>
        <div>
          <Label htmlFor="dish-prep" className={fieldLabel}>
            Preparation, in minutes
          </Label>
          <Input
            id="dish-prep"
            inputMode="numeric"
            className="mt-2 figures"
            maxLength={3}
            value={f.prepMinutes}
            onChange={(e) => setF({ ...f, prepMinutes: e.target.value.replace(/\D/g, '') })}
          />
          <p className="mt-1.5 text-xs text-muted-foreground">
            0 for something served as it is, like bottled water: it skips the kitchen and the bar and is ready at once.
          </p>
        </div>
        {prepares ? (
          <div>
            <Label htmlFor="dish-station" className={fieldLabel}>
              Prepared at
            </Label>
            <Select value={f.stationId} onValueChange={(s) => setF({ ...f, stationId: s })}>
              <SelectTrigger id="dish-station" className="mt-2 w-full">
                <SelectValue placeholder="Pick a station" />
              </SelectTrigger>
              <SelectContent>
                {live.map((s) => (
                  <SelectItem key={s.id} value={s.id}>
                    {s.name}
                    {s.active ? '' : ' (switched off)'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        ) : null}
        <PhotoField
          id="dish-photo"
          label="Photo (optional)"
          hint="Guests see it beside the dish. A photo from the phone is shrunk before it is sent."
          current={photoUrl ?? null}
          file={photo}
          onFile={setPhoto}
          removed={removed}
          onRemoved={setRemoved}
        />
        <SwitchRow
          id="dish-active"
          label="On the menu"
          note="Off, guests don't see it and it can't be ordered. It stays here to switch back on."
          checked={f.active}
          onChange={(a) => setF({ ...f, active: a })}
        />
        {problem ? <Notice tone="stop">{problem}</Notice> : null}
      </Sheet>
    </>
  );
}

/** Sold out for now, or back: one tap, from the dish's row. */
export function AvailableSwitch({
  id,
  name,
  available,
  disabled,
}: {
  id: string;
  name: string;
  available: boolean;
  disabled?: boolean;
}) {
  const { busy, problem, run } = useAct();
  return (
    <span className="flex flex-col items-end gap-1">
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
        <span className={available ? 'text-muted-foreground' : 'text-warning'}>
          {available ? 'Available' : 'Sold out'}
        </span>
        <Switch
          checked={available}
          disabled={disabled || busy}
          aria-label={`${name} available`}
          onCheckedChange={(on) =>
            run(() => setAvailableAction(id, on), on ? `${name} is back on` : `${name} is sold out`)
          }
        />
      </label>
      {problem ? (
        <span role="alert" className="text-xs font-medium text-destructive">
          {problem}
        </span>
      ) : null}
    </span>
  );
}

// ---------------------------------------------------------------- the guest page and the invoice code

export interface GuestPageValues {
  guestOrdering: boolean;
  brandColour: string | null;
  logoUrl: string | null;
  invoiceCode: string;
}

export function GuestPageForm({ initial, fy, disabled }: { initial: GuestPageValues; fy: string; disabled?: boolean }) {
  const [guestOrdering, setGuestOrdering] = useState(initial.guestOrdering);
  const [colour, setColour] = useState(initial.brandColour ?? '');
  const [code, setCode] = useState(initial.invoiceCode);
  const [logo, setLogo] = useState<File | null>(null);
  const [removed, setRemoved] = useState(false);
  const { busy, problem, run } = useAct();
  const validColour = /^#[0-9a-fA-F]{6}$/.test(colour);
  const save = () =>
    run(
      async () => {
        const fd = new FormData();
        fd.set('guestOrdering', guestOrdering ? 'yes' : 'no');
        fd.set('brandColour', colour);
        fd.set('invoiceCode', code);
        // A logo is often a PNG with a see-through background, which shrinking to JPEG would fill in black: a small one goes as it is.
        if (logo)
          fd.set(
            'logo',
            (logo.type === 'image/png' || logo.type === 'image/webp') && logo.size <= LOGO_AS_IS_BYTES
              ? logo
              : await shrinkPhoto(logo),
          );
        if (removed && !logo) fd.set('removeLogo', 'yes');
        return saveGuestPageAction(fd);
      },
      'Guest page saved',
      () => {
        setLogo(null);
        setRemoved(false);
      },
    );
  return (
    <div className="space-y-4 rounded-2xl bg-card p-4">
      <SwitchRow
        id="gp-ordering"
        label="Guests order from their phones"
        disabled={disabled}
        note={
          guestOrdering
            ? 'Each order waits for a waiter to accept it before it goes to the kitchen or the bar.'
            : 'Off, the menu still shows when guests scan the code, and they order through a waiter.'
        }
        checked={guestOrdering}
        onChange={setGuestOrdering}
      />
      <div>
        <Label htmlFor="gp-colour-text" className={fieldLabel}>
          Brand colour (optional)
        </Label>
        <div className="mt-2 flex items-center gap-2">
          <input
            type="color"
            aria-label="Pick the brand colour"
            disabled={disabled}
            value={validColour ? colour.toLowerCase() : '#1f6f4a'}
            onChange={(e) => setColour(e.target.value)}
            className="h-11 w-14 shrink-0 cursor-pointer rounded-2xl bg-card p-1"
          />
          <Input
            id="gp-colour-text"
            className="figures"
            maxLength={7}
            disabled={disabled}
            value={colour}
            onChange={(e) => setColour(e.target.value.trim())}
            placeholder="#1f6f4a"
          />
          {colour ? (
            <Button type="button" variant="ghost" disabled={disabled} onClick={() => setColour('')}>
              Clear
            </Button>
          ) : null}
        </div>
        <p className="mt-1.5 text-xs text-muted-foreground">
          The guest menu&apos;s header takes this colour. Empty uses the standard look.
        </p>
      </div>
      {disabled ? null : (
        <PhotoField
          id="gp-logo"
          label="Logo (optional)"
          hint="Shown at the top of the guest menu."
          current={initial.logoUrl}
          file={logo}
          onFile={setLogo}
          removed={removed}
          onRemoved={setRemoved}
        />
      )}
      <div>
        <Label htmlFor="gp-code" className={fieldLabel}>
          Invoice code
        </Label>
        <Input
          id="gp-code"
          className="mt-2 w-28 uppercase figures"
          maxLength={3}
          disabled={disabled}
          value={code}
          onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ''))}
        />
        <p className="mt-1.5 text-xs text-muted-foreground">
          1 to 3 letters or digits, unique in the business. Bills are numbered with it, like {code || 'LP'}/{fy}/000001.
          It can&apos;t change once a bill carries it.
        </p>
      </div>
      {problem ? <Notice tone="stop">{problem}</Notice> : null}
      {disabled ? null : (
        <Button
          size="lg"
          className="w-full sm:w-auto"
          disabled={busy || !code || (!!colour && !validColour)}
          onClick={save}
        >
          {busy ? <Spinner aria-hidden /> : <Save aria-hidden />}Save guest page
        </Button>
      )}
    </div>
  );
}
