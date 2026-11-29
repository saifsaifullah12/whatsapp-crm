import { cn } from "@/lib/utils";

interface IosSpinnerProps {
  size?: "sm" | "md" | "lg";
  className?: string;
}

const sizeMap = {
  sm: "size-4",
  md: "size-6",
  lg: "size-9",
};

const BARS = Array.from({ length: 12 });

export function IosSpinner({ size = "md", className }: IosSpinnerProps) {
  return (
    <div
      role="status"
      aria-label="Loading"
      className={cn(
        "relative inline-block text-muted-foreground",
        sizeMap[size],
        className
      )}
    >
      {BARS.map((_, i) => (
        <span
          key={i}
          className="absolute left-1/2 top-1/2 h-[28%] w-[9%] -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
          style={{
            transform: `rotate(${i * 30}deg) translateY(-130%)`,
            animation: "ios-spinner-fade 1s linear infinite",
            animationDelay: `${-(1 - i / 12)}s`,
          }}
        />
      ))}
    </div>
  );
}