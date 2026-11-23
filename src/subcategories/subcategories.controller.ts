import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Req,
  UploadedFiles,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { Request } from 'express';
import { AnyFilesInterceptor } from '@nestjs/platform-express';
import { SubcategoriesService } from './subcategories.service';
import { ProductsService } from '../products/products.service';
import { QueryProductDto } from '../products/dto/query-product.dto';
import { CreateSubcategoryDto } from './dto/create-subcategory.dto';
import { UpdateSubcategoryDto } from './dto/update-subcategory.dto';
import { QuerySubcategoryDto } from './dto/query-subcategory.dto';
import { StaffAuthGuard } from '../auth/guards/staff-auth.guard';
import { SUBCATEGORY_MULTER_OPTIONS } from '../uploads/uploads.config';

@Controller('subcategories')
export class SubcategoriesController {
  constructor(
    private readonly subcategoriesService: SubcategoriesService,
    private readonly productsService: ProductsService,
  ) {}

  @Get()
  findAll(@Query() query: QuerySubcategoryDto) {
    return this.subcategoriesService.findAll(query);
  }

  @Get('category/:categoryId')
  findByCategory(@Param('categoryId') categoryId: string) {
    return this.subcategoriesService.findByCategoryId(categoryId);
  }

  @Get(':id')
  findOne(@Param('id') id: string) {
    return this.subcategoriesService.findOne(id);
  }

  @Get(':id/products')
  findProducts(@Param('id') id: string, @Query() query: QueryProductDto) {
    return this.productsService.findBySubcategory(id, query);
  }

  @Post()
  @UseGuards(StaffAuthGuard)
  @UseInterceptors(AnyFilesInterceptor(SUBCATEGORY_MULTER_OPTIONS))
  create(
    @Body() dto: CreateSubcategoryDto,
    @UploadedFiles() files?: Express.Multer.File[],
    @Req() req?: Request,
  ) {
    return this.subcategoriesService.create(dto, files, req);
  }

  @Patch(':id')
  @UseGuards(StaffAuthGuard)
  @UseInterceptors(AnyFilesInterceptor(SUBCATEGORY_MULTER_OPTIONS))
  update(
    @Param('id') id: string,
    @Body() dto: UpdateSubcategoryDto,
    @UploadedFiles() files?: Express.Multer.File[],
    @Req() req?: Request,
  ) {
    return this.subcategoriesService.update(id, dto, files, req);
  }

  @Delete(':id')
  @UseGuards(StaffAuthGuard)
  @HttpCode(HttpStatus.NO_CONTENT)
  remove(@Param('id') id: string) {
    return this.subcategoriesService.remove(id);
  }
}
