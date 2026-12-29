import { Body, Controller, Delete, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { PolicyConstants } from '../../common/constants';
import { RequireRoles } from './auth.guards';
import { RoleHierarchyService } from './role-hierarchy.service';

@ApiTags('Roles')
@Controller('api/Roles')
@RequireRoles(PolicyConstants.AdminRole)
export class RoleController {
  constructor(private readonly roleHierarchy: RoleHierarchyService) {}

  @Get()
  getGraph() {
    return this.roleHierarchy.getGraph();
  }

  @Post()
  createRole(@Body() body: { name: string }) {
    return this.roleHierarchy.createRole(body?.name);
  }

  @Post('inclusions')
  @HttpCode(200)
  addInclusion(@Body() body: { parentRoleId: number; childRoleId: number }) {
    return this.roleHierarchy.addInclusion(body?.parentRoleId, body?.childRoleId);
  }

  @Delete('inclusions')
  removeInclusion(
    @Query('parentRoleId') parentRoleId: string,
    @Query('childRoleId') childRoleId: string,
  ) {
    return this.roleHierarchy.removeInclusion(Number(parentRoleId), Number(childRoleId));
  }
}
