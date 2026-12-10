import DishesSchema from './dishes.model.js';
import { asyncHandler } from '../../middleware/asyncHandler.js';
import LocalModel from '../local/local.model.js';
import { dishesSchema } from '../../libs/schema/dish.js';
import { Types } from 'mongoose';

const controller = {};




controller.setDishe = asyncHandler(async (req, res) => {
    const idLocaLQuery = req.query.id;

    const bodyValidate = await dishesSchema.validate(req.body, {
        abortEarly: false,
        stripUnknown: true
    });

    const establishmentExists = await LocalModel.exists({ _id: idLocaLQuery });
    if (!establishmentExists) {
        return res.status(404).json({ error: 'Establishment not found', message: 'El establecimiento no existe', status: 404 });
    }

    const createDish = new DishesSchema(bodyValidate);
    await createDish.save();

    const establishmentUpdate = await LocalModel.findByIdAndUpdate(
        idLocaLQuery,
        { $addToSet: { dishes: createDish._id } },
        { new: true }
    );

    return res.status(200).json({
        message: 'The resource was successfully create',
        newDish: createDish,
        establishment: establishmentUpdate
    });
}), 






controller.getDishe = async (req, res) => {
    try {
        const diches = await DishesSchema.find();
        return res.status(200).json(diches);
    } 
    catch(error) {
        console.log(error);
        return res.status(500).json({ error : error });
    }
};



controller.getDishById = async (req, res) => {
    try {
        const { id } = req.params;

        if (!Types.ObjectId.isValid(id)) return res.status(400).json({
            error: 'The objectId of the dish parameter is invalid'
        });

        const result = await DishesSchema.findById(id);
        if(result) return res.json({data: result, status: 200});
        return res.status(404).json({error: 'Document not found', status: 404});
    } 
    catch (a) {
        return console.log(a), res.status(500).json({
        error: a
        });
    }
}, 






controller.putDish = asyncHandler(async (req, res) => {
    const { id } = req.params;

    if (!Types.ObjectId.isValid(id)) return res.status(400).json({
        error: 'The objectId of the dish parameter is invalid',
        message: 'El identificador del plato no es válido'
    });

    const dataValidate = await dishesSchema.validate(req.body, {
        abortEarly: false,
        stripUnknown: true
    });

    const result = await DishesSchema.findByIdAndUpdate(id, dataValidate, { new: true });

    if (!result) return res.status(404).json({ error: 'Document not found', message: 'El plato no existe', status: 404 });
    return res.status(200).json({ data: result, status: 200 });
}), 



controller.deleteDishComplete = async (req, res) => {
  try {
        const idEstablishment = req.query.id;
        const dish = req.query.dish;

        if (!Types.ObjectId.isValid(dish)) return res.status(400).json({
            error: 'The objectId of the dish parameter is invalid'
        });


        const dishDataValidate = await DishesSchema.findById(dish);

        if (dishDataValidate === null) return res.status(404).json({
            error: 'There is no resource related to the dish id'
        });


        const result = await LocalModel.findByIdAndUpdate(
            idEstablishment,
            { $pull: { dishes: dish } },
            { new: true }
        ).select('-img');

        if (!result) return res.status(404).json({
            error: 'Establishment not found',
            message: 'El establecimiento no existe'
        });

        return res.status(200).json({
            message: 'The resource was successfully deleted',
            resultDish: result.dishes
        });
    } 
    catch (error) {
        return console.log(error), res.status(500).json({error: error});
    }
};




export default controller;