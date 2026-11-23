import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Request } from 'express';
import { PrismaService } from '../database/prisma.service';
import { slugify } from '../common/utils/slugify';
import { handlePrismaError } from '../common/utils/prisma-error.util';
import { CreateSubcategoryDto } from './dto/create-subcategory.dto';
import { UpdateSubcategoryDto } from './dto/update-subcategory.dto';
import { QuerySubcategoryDto } from './dto/query-subcategory.dto';
import { getSubcategoryFullImageUrl } from '../uploads/uploads.config';

@Injectable()
export class SubcategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateSubcategoryDto, files?: Express.Multer.File[], req?: Request) {
    const category = await this.prisma.category.findUnique({
      where: { id: dto.categoryId },
    });
    if (!category) {
      throw new BadRequestException(`Category with ID '${dto.categoryId}' not found`);
    }

    if (files && files.length > 0) {
      dto.imageUrl = getSubcategoryFullImageUrl(files[0].filename, req);
    }

    try {
      return await this.prisma.subcategory.create({
        data: {
          name: dto.name,
          slug: dto.slug ?? slugify(dto.name),
          description: dto.description,
          imageUrl: dto.imageUrl,
          categoryId: dto.categoryId,
          isActive: dto.isActive ?? true,
        },
        include: {
          category: {
            select: { id: true, name: true, slug: true },
          },
          _count: {
            select: { products: true },
          },
        },
      });
    } catch (error) {
      handlePrismaError(error, 'Subcategory');
    }
  }

  async findAll(query: QuerySubcategoryDto = {}) {
    const where: any = {};

    if (query.categoryId) {
      where.categoryId = query.categoryId;
    }

    if (query.isActive !== undefined) {
      where.isActive = query.isActive;
    }

    if (query.search) {
      where.OR = [
        { name: { contains: query.search, mode: 'insensitive' } },
        { description: { contains: query.search, mode: 'insensitive' } },
      ];
    }

    return this.prisma.subcategory.findMany({
      where,
      orderBy: { name: 'asc' },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
        _count: {
          select: { products: true },
        },
      },
    });
  }

  async findByCategoryId(categoryId: string) {
    return this.prisma.subcategory.findMany({
      where: { categoryId, isActive: true },
      orderBy: { name: 'asc' },
      include: {
        _count: {
          select: { products: true },
        },
      },
    });
  }

  async findOne(id: string) {
    const subcategory = await this.prisma.subcategory.findUnique({
      where: { id },
      include: {
        category: {
          select: { id: true, name: true, slug: true },
        },
        _count: {
          select: { products: true },
        },
      },
    });
    if (!subcategory) {
      throw new NotFoundException(`Subcategory with ID '${id}' not found`);
    }
    return subcategory;
  }

  async update(id: string, dto: UpdateSubcategoryDto, files?: Express.Multer.File[], req?: Request) {
    await this.findOne(id);

    if (dto.categoryId) {
      const category = await this.prisma.category.findUnique({
        where: { id: dto.categoryId },
      });
      if (!category) {
        throw new BadRequestException(`Category with ID '${dto.categoryId}' not found`);
      }
    }

    if (files && files.length > 0) {
      dto.imageUrl = getSubcategoryFullImageUrl(files[0].filename, req);
    }

    try {
      return await this.prisma.subcategory.update({
        where: { id },
        data: {
          name: dto.name,
          slug: dto.slug,
          description: dto.description,
          imageUrl: dto.imageUrl,
          categoryId: dto.categoryId,
          isActive: dto.isActive,
        },
        include: {
          category: {
            select: { id: true, name: true, slug: true },
          },
          _count: {
            select: { products: true },
          },
        },
      });
    } catch (error) {
      handlePrismaError(error, 'Subcategory');
    }
  }

  async remove(id: string) {
    await this.findOne(id);
    try {
      await this.prisma.subcategory.delete({ where: { id } });
    } catch (error) {
      handlePrismaError(error, 'Subcategory');
    }
  }
}
