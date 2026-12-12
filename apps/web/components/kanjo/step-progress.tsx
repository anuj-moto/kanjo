import { cn } from 'cn';
import { Progress } from '@/components/ui/progress';

/** "Step 2 of 5" over a thin bar, for a flow done in steps. */
export function StepProgress({
  step,
  of,
  label,
  className,
}: {
  step: number;
  of: number;
  label?: string;
  className?: string;
}) {
  return (
    <div className={cn('space-y-2', className)}>
      <div className="flex items-baseline justify-between text-sm">
        <span className="font-medium text-muted-foreground">
          Step {step} of {of}
        </span>
        {label ? <span className="font-semibold">{label}</span> : null}
      </div>
      <Progress value={(step / of) * 100} aria-label={`Step ${step} of ${of}`} />
    </div>
  );
}
