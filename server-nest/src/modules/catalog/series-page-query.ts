import { SelectQueryBuilder } from 'typeorm';
import { AgeRating, PersonRole, PublicationStatus } from '../../common/enums';
import { Series } from '../../infrastructure/database/entities';
import { AuthenticatedPrincipal } from '../auth/auth.guards';

type SeriesQuery = SelectQueryBuilder<Series>;

export function scopeSeriesPage(query: SeriesQuery, libraryIds: number[], principal: AuthenticatedPrincipal): void {
  if (libraryIds.length === 0) {
    query.andWhere('1 = 0');
    return;
  }
  query.andWhere(
    'EXISTS (SELECT 1 FROM LibrarySeries ls WHERE ls.seriesId = s.id AND ls.libraryId IN (:...accessibleLibraries))',
    { accessibleLibraries: libraryIds },
  );
  if (principal.isAdmin || principal.ageRestriction === AgeRating.NotApplicable) return;

  const age = 'COALESCE(m.ageRating, :unknownAge)';
  query.andWhere(
    `(${age} = :unrestrictedAge OR (${age} = :unknownAge AND :includeUnknowns = 1)
       OR (${age} <> :unknownAge AND ${age} <= :ageRestriction))`,
    {
      unrestrictedAge: AgeRating.NotApplicable,
      unknownAge: AgeRating.Unknown,
      includeUnknowns: principal.ageRestrictionIncludeUnknowns ? 1 : 0,
      ageRestriction: principal.ageRestriction,
    },
  );
}

interface FilterStatement {
  field: number | string;
  comparison?: number;
  value?: unknown;
}

export function filterSeriesPage(query: SeriesQuery, statements: FilterStatement[], allowedLibraryIds: number[]): number[] {
  let preferredLibraries: number[] = [];
  for (const [index, statement] of statements.entries()) {
    const raw = String(statement.value ?? '').trim();
    if (!raw) continue;
    const field = Number(statement.field);
    const comparison = Number(statement.comparison ?? 0);
    const negative = comparison === 8 || comparison === 9;
    const param = `filter${index}`;
    const value = `:${param}`;
    const ids = () => [...new Set(raw.split(',').map(Number).filter(id => Number.isInteger(id) && id > 0))];
    const applyValues = (column: string, values: (number | string)[]) => {
      if (values.length) query.andWhere(`${column} ${negative ? 'NOT IN' : 'IN'} (:...${param})`, { [param]: values });
    };
    const matchRelation = (table: string, column: string, condition: string, values: number[]) => {
      if (values.length === 0) return;
      const rows = `FROM ${table} rel WHERE ${condition} AND rel.${column} IN (:...${param})`;
      if (comparison === 6) {
        query.andWhere(`(SELECT COUNT(DISTINCT rel.${column}) ${rows}) = ${values.length}`, { [param]: values });
      } else {
        query.andWhere(`${negative ? 'NOT ' : ''}EXISTS (SELECT 1 ${rows})`, { [param]: values });
      }
    };

    switch (field) {
      case 1: { // SeriesName
        const matches = (column: string) => {
          const name = `comi_lower(COALESCE(${column}, ''))`;
          if (comparison === 9) return `${name} <> ${value}`;
          if (comparison === 10) return `instr(${name}, ${value}) = 1`;
          if (comparison === 11) return `substr(${name}, -length(${value})) = ${value}`;
          return `instr(${name}, ${value}) > 0`;
        };
        query.andWhere(`(${matches('s.name')} ${comparison === 9 ? 'AND' : 'OR'} ${matches('s.localizedName')})`, {
          [param]: raw.toLowerCase(),
        });
        break;
      }
      case 2: // PublicationStatus
        applyValues(`COALESCE(m.publicationStatus, ${PublicationStatus.OnGoing})`, raw.split(',').map(Number).filter(Number.isInteger));
        break;
      case 3: // Languages
        applyValues("comi_lower(COALESCE(m.language, ''))", raw.toLowerCase().split(',').map(part => part.trim()).filter(Boolean));
        break;
      case 4: // AgeRating
        applyValues(`COALESCE(m.ageRating, ${AgeRating.Unknown})`, raw.split(',').map(Number).filter(Number.isInteger));
        break;
      case 6: // Tags
        matchRelation('SeriesMetadataTag', 'tagId', 'rel.seriesMetadataId = m.id', ids());
        break;
      case 17: // Writers
        matchRelation('SeriesMetadataPeople', 'personId', `rel.seriesMetadataId = m.id AND rel.role = ${PersonRole.Writer}`, ids());
        break;
      case 18: // Genres
        matchRelation('GenreSeriesMetadata', 'genreId', 'rel.seriesMetadataId = m.id', ids());
        break;
      case 19: { // Libraries
        const requested = ids();
        if (!requested.length) break;
        if (!negative) preferredLibraries = requested;
        const allowed = requested.filter(id => allowedLibraryIds.includes(id));
        if (allowed.length) {
          query.andWhere(`${negative ? 'NOT ' : ''}EXISTS (
            SELECT 1 FROM LibrarySeries ls WHERE ls.seriesId = s.id AND ls.libraryId IN (:...${param})
          )`, { [param]: allowed });
        } else if (!negative) {
          query.andWhere('1 = 0');
        }
        break;
      }
      case 21: // Formats
        applyValues('s.format', raw.split(',').map(Number).filter(Number.isInteger));
        break;
      case 22: { // ReleaseYear
        const year = Number(raw);
        if (!Number.isInteger(year)) break;
        const operator = ({1: '>', 2: '>=', 3: '<', 4: '<='} as Record<number, string>)[comparison] ?? '=';
        query.andWhere(`COALESCE(m.releaseYear, 0) ${operator} ${value}`, { [param]: year });
        break;
      }
    }
  }
  return preferredLibraries;
}
