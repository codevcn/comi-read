import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { AppRole, RoleInclusion } from '../../infrastructure/database/entities';

interface RoleGraphSnapshot {
  roles: AppRole[];
  byId: Map<number, AppRole>;
  idByNormName: Map<string, number>;
  childrenByParentId: Map<number, number[]>;
  inclusions: Array<{ parentRoleId: number; childRoleId: number }>;
  loadedAtMs: number;
}

@Injectable()
export class RoleHierarchyService {
  private snapshot: RoleGraphSnapshot | null = null;
  private loadingPromise: Promise<RoleGraphSnapshot> | null = null;

  constructor(
    @InjectRepository(AppRole) private readonly roleRepo: Repository<AppRole>,
    @InjectRepository(RoleInclusion) private readonly inclusionRepo: Repository<RoleInclusion>,
  ) {}

  invalidateCache(): void {
    this.snapshot = null;
  }

  private async loadGraph(): Promise<RoleGraphSnapshot> {
    if (this.snapshot) return this.snapshot;
    if (this.loadingPromise) return this.loadingPromise;

    this.loadingPromise = (async () => {
      const [roles, inclusionRows] = await Promise.all([
        this.roleRepo.find({ order: { name: 'ASC' } }),
        this.inclusionRepo.find(),
      ]);
      const byId = new Map<number, AppRole>();
      const idByNormName = new Map<string, number>();
      for (const r of roles) {
        byId.set(r.id, r);
        idByNormName.set(r.normalizedName, r.id);
      }
      const childrenByParentId = new Map<number, number[]>();
      const inclusions = inclusionRows.map((row) => {
        const list = childrenByParentId.get(row.parentRoleId) ?? [];
        list.push(row.childRoleId);
        childrenByParentId.set(row.parentRoleId, list);
        return { parentRoleId: row.parentRoleId, childRoleId: row.childRoleId };
      });
      const snap: RoleGraphSnapshot = {
        roles,
        byId,
        idByNormName,
        childrenByParentId,
        inclusions,
        loadedAtMs: Date.now(),
      };
      this.snapshot = snap;
      return snap;
    })().finally(() => {
      this.loadingPromise = null;
    });

    return this.loadingPromise;
  }

  /**
   * Expands direct role names into effective roles by traversing `RoleInclusions` (BFS with cycle guard).
   */
  async expandRoles(directRoleNames: string[]): Promise<string[]> {
    const graph = await this.loadGraph();
    const visitedIds = new Set<number>();
    const effectiveNames = new Set<string>();
    const queue: number[] = [];

    for (const rawName of directRoleNames) {
      const trimmed = String(rawName ?? '').trim();
      if (!trimmed) continue;
      effectiveNames.add(trimmed);
      const id = graph.idByNormName.get(trimmed.toUpperCase());
      if (id !== undefined && !visitedIds.has(id)) {
        visitedIds.add(id);
        queue.push(id);
      }
    }

    while (queue.length > 0) {
      const current = queue.shift()!;
      const role = graph.byId.get(current);
      if (role) effectiveNames.add(role.name);

      const children = graph.childrenByParentId.get(current) ?? [];
      for (const childId of children) {
        if (!visitedIds.has(childId)) {
          visitedIds.add(childId);
          queue.push(childId);
        }
      }
    }

    return [...effectiveNames];
  }

  private hasPath(graph: RoleGraphSnapshot, startId: number, targetId: number): boolean {
    const visited = new Set<number>([startId]);
    const queue = [startId];
    while (queue.length > 0) {
      const cur = queue.shift()!;
      if (cur === targetId) return true;
      for (const next of graph.childrenByParentId.get(cur) ?? []) {
        if (!visited.has(next)) {
          visited.add(next);
          queue.push(next);
        }
      }
    }
    return false;
  }

  async getGraph() {
    const graph = await this.loadGraph();
    return {
      roles: graph.roles.map((r) => ({
        id: r.id,
        name: r.name,
        normalizedName: r.normalizedName,
        includes: (graph.childrenByParentId.get(r.id) ?? [])
          .map((cid) => graph.byId.get(cid)?.name)
          .filter(Boolean),
      })),
      inclusions: graph.inclusions.map((inc) => ({
        parentRoleId: inc.parentRoleId,
        parentRoleName: graph.byId.get(inc.parentRoleId)?.name ?? '',
        childRoleId: inc.childRoleId,
        childRoleName: graph.byId.get(inc.childRoleId)?.name ?? '',
      })),
    };
  }

  async createRole(nameRaw: string) {
    const name = String(nameRaw ?? '').trim();
    if (!name || name.length > 48) {
      throw new BadRequestException('Role name must be 1-48 characters');
    }
    const normalizedName = name.toUpperCase();
    const existing = await this.roleRepo.findOne({ where: { normalizedName } });
    if (existing) {
      throw new ConflictException(`Role '${name}' already exists`);
    }
    const saved = await this.roleRepo.save(this.roleRepo.create({ name, normalizedName }));
    this.invalidateCache();
    return { id: saved.id, name: saved.name, normalizedName: saved.normalizedName, includes: [] };
  }

  async addInclusion(parentRoleId: number, childRoleId: number) {
    const pId = Number(parentRoleId);
    const cId = Number(childRoleId);
    if (!Number.isInteger(pId) || !Number.isInteger(cId) || pId <= 0 || cId <= 0) {
      throw new BadRequestException('Valid parentRoleId and childRoleId are required');
    }
    if (pId === cId) {
      throw new BadRequestException('A role cannot include itself');
    }
    const graph = await this.loadGraph();
    if (!graph.byId.has(pId) || !graph.byId.has(cId)) {
      throw new NotFoundException('Parent or child role not found');
    }
    if (this.hasPath(graph, cId, pId)) {
      throw new BadRequestException('Adding this inclusion would create a circular role hierarchy');
    }
    const existing = await this.inclusionRepo.findOne({ where: { parentRoleId: pId, childRoleId: cId } });
    if (!existing) {
      await this.inclusionRepo.save(this.inclusionRepo.create({ parentRoleId: pId, childRoleId: cId }));
    }
    this.invalidateCache();
    return this.getGraph();
  }

  async removeInclusion(parentRoleId: number, childRoleId: number) {
    const pId = Number(parentRoleId);
    const cId = Number(childRoleId);
    if (!Number.isInteger(pId) || !Number.isInteger(cId)) {
      throw new BadRequestException('Valid parentRoleId and childRoleId are required');
    }
    await this.inclusionRepo.delete({ parentRoleId: pId, childRoleId: cId });
    this.invalidateCache();
    return this.getGraph();
  }
}
