import { forwardRef, useMemo, type ComponentProps } from "react";
import {
  Link as RouterLink,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams as useRrSearchParams,
} from "react-router-dom";

type RouterLinkProps = Omit<ComponentProps<typeof RouterLink>, "to"> & {
  href?: ComponentProps<typeof RouterLink>["to"];
  to?: ComponentProps<typeof RouterLink>["to"];
  prefetch?: boolean;
};

/**
 * Drop-in React Router link that accepts `href` (Next.js convention) or `to`.
 */
export const Link = forwardRef<HTMLAnchorElement, RouterLinkProps>(
  function Link({ href, to, prefetch: _prefetch, ...rest }, ref) {
    return <RouterLink ref={ref} to={to ?? href ?? "/"} {...rest} />;
  }
);

export default Link;

export function useRouter() {
  const navigate = useNavigate();
  return useMemo(
    () => ({
      push: (url: string, _opts?: { scroll?: boolean }) => navigate(url),
      replace: (url: string, _opts?: { scroll?: boolean }) =>
        navigate(url, { replace: true }),
      back: () => navigate(-1),
      refresh: () => navigate(0),
    }),
    [navigate]
  );
}

export function usePathname(): string {
  return useLocation().pathname;
}

export function useSearchParams(): URLSearchParams {
  const [searchParams] = useRrSearchParams();
  return searchParams;
}

export { useParams };
