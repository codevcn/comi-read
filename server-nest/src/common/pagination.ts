import type { Response } from 'express';
import { Headers } from './constants';

export function paginateArray<T>(
  res: Response,
  items: T[],
  pageNumber?: string | number,
  pageSize?: string | number,
): T[] {
  const page = Math.max(1, Number(pageNumber) || 1);
  const size = Math.max(1, Number(pageSize) || Math.max(20, items.length || 20));
  const totalItems = items.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  res.setHeader(
    Headers.Pagination,
    JSON.stringify({ currentPage: page, itemsPerPage: size, totalItems, totalPages }),
  );
  res.setHeader('Access-Control-Expose-Headers', `${Headers.Pagination}, ${Headers.ContentDisposition}`);
  return pageNumber !== undefined || pageSize !== undefined
    ? items.slice((page - 1) * size, page * size)
    : items;
}
